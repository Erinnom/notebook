# REPORT — Phase 2 (BACKEND)

Date : 2026-12-15 · Périmètre : `server/` + `worker/src/index.ts` (+ test worker optionnel non livré).
Contractuels de référence : `contracts/openapi.yaml` (17 chemins / 21 opérations), `contracts/data-model.md`,
`contracts/websocket-protocol.md`, `contracts/render-job.md`.

## 1. État — VERT

- **Tests : 30/30 verts** (`npm test --workspace @notebook/server`, 3 fichiers : `rights.test.ts` 10,
  `api.test.ts` 11, `collab.test.ts` 9) contre PostgreSQL 18 et Redis 8 réels (conteneurs `nb-pg` / `nb-redis`).
- **Builds verts** : `npm run build --workspace @notebook/server` (`tsc -b` → `server/dist/index.js`) et
  `npm run build --workspace @notebook/worker` (`tsc -b` → `worker/dist/src/index.js`, consommé par
  `infra/worker-entry.mjs`).
- Les **21 opérations** du contrat OpenAPI sont toutes exercées par la suite (voir §4).

## 2. Livraisons

### server/ (Fastify 5 + Hocuspocus + BullMQ producteur)

| Module | Rôle |
| --- | --- |
| `src/config.ts` | Config zod alignée sur `.env.example` et `docker-compose.yml` (aucun secret journalisé). |
| `src/db/` | Pool `pg`, migrateur (`migrations/001_init.sql`, miroir du data-model), requêtes **100 % paramétrées** (users, sessions, documents, shares, assets, renderJobs). |
| `src/auth/` | Argon2id (`@node-rs/argon2`), sessions : jeton opaque 256 bits, **SHA-256 en base**, cookie `nb_session` HttpOnly/Secure/SameSite=Lax, TTL `SESSION_TTL_SEC`. |
| `src/routes/` | auth (register/login/logout/me), documents (CRUD + recherche + pagination curseur), shares (create/revoke/list, max 50 → 409), assets (upload magic-bytes ≤ 5 MiB, service cookie **ou** `X-Share-Token`), render (202 `{jobId,status,reused}`, statut, export.pdf 200/409), guest (`/api/s/{token}` resolve → `{documentId,title,role,expiresAt}`, 404/410), health (200/503). |
| `src/render/` | File BullMQ `render` : `attempts: 1`, dédup par hash markdown+format (`reused`), persistance `render_jobs` via événements BullMQ, lecture `resultUrl` avec gardes nom-nu. |
| `src/collab/` | Hocuspocus 4 monté sur le **même `http.Server`** que Fastify via `crossws` (`collab.attachUpgrade(app.server)`) : `onAuthenticate` (cookie session ou jeton de partage), scopes `read-write`/`readonly` via `connectionConfig.readOnly`, awareness stampé côté serveur, révocation à chaud (Redis `share:revoked:<shareId>` → fermeture **4410**), messages > 1 MiB → **4411**, échecs d'auth **4401/4403/4404**, persistance `yjs_state` + `content_md`. |
| `src/app.ts`, `src/index.ts` | App Fastify (cookie, CSRF, rate-limit, multipart, static SPA + repli), `serverFactory` partagé avec Hocuspocus, arrêt gracieux, handler 404 **unique** au format `{error:{code,message}}`. |

### worker/src/index.ts

Entrée BullMQ : consomme la file `render`, valide le payload, détecte le moteur LaTeX **une fois** puis le
réutilise, exécute `renderJob` (pipeline Phase 1), retourne le `RenderResult` (n'écrit jamais en base),
arrêt gracieux SIGTERM/SIGINT. Concurrence `WORKER_CONCURRENCY`.

## 3. Dépendances ajoutées (épinglages exacts, stables au moment du choix)

`server/package.json` — dependencies : `@fastify/cookie` 11.1.5, `@fastify/csrf-protection` 8.0.2,
`@fastify/multipart` 10.1.10, `@fastify/rate-limit` 11.3.0, `@fastify/static` 11.0.0,
`@hocuspocus/common` 4.10.0, `@hocuspocus/extension-database` 4.10.0 (voir divergence D6),
`@hocuspocus/server` 4.10.0, `@node-rs/argon2` 2.2.2, `bullmq` 6.7.14, `crossws` 0.4.17, `fastify` 5.12.9,
`ioredis` 6.1.1, `pg` 8.23.1, `y-protocols` 1.0.7, `yjs` 13.6.33, `zod` 4.6.7.
devDependencies : `@hocuspocus/provider` 4.10.0, `@types/node` 26.6.12, `@types/pg` 8.23.1, `@types/ws` 8.18.2,
`lib0` 0.2.121, `tsx` 4.23.16, `typescript` 5.9.3, `vitest` 5.1.2, `ws` 8.23.2.
`worker/package.json` : inchangé (`bullmq` 6.7.14, `ioredis` 6.1.1 déjà présents).
`package-lock.json` : committed par l'orchestrateur (`4bad81a`), pas par l'agent BACKEND.

Note npm : les scripts d'installation de `esbuild@0.28.2` et `msgpackr-extract@3.0.7` ne sont pas couverts par
`allowScripts` (avertissement) ; les tests passent sans eux.

## 4. Couverture contractuelle (21/21 opérations testées)

- `health` → 200 `{status,db,redis}` (test api) ; extension 503 documentée (D4).
- `register/login/logout/me` → rights.test (cycle complet, 401, 409 email dupliqué).
- `listDocuments/createDocument/getDocument/updateDocument/deleteDocument` → api.test (CRUD, recherche,
  pagination curseur `limit=2`), droits cross-users (404/403) dans rights.test.
- `uploadAsset/getAsset` → api.test (PNG 1×1 → 201, magic invalide → 400, nom sanitizé, > 5 MiB → 413),
  rights.test (jeton d'un autre document → 403, sans preuve → 403, propriétaire → 200).
- `listShares/createShare/revokeShare` → rights.test (201 avec `token` en clair + `url`, révocation idempotente
  204, `/api/s` → 410 après révocation, limite 50 → 409).
- `renderDocument/renderStatus/exportPdf` → api.test : **E2E rendu HTML** (202 → worker BullMQ in-process →
  done → résultat servi), anti-double-rendu (`reused`), **PDF réel via podman** (`texlive/texlive`, export.pdf
  409 puis 200 `application/pdf`), rendu invité `/api/s/{token}/render`, B sans partage → 403.
- `resolveShare/guestRender/guestRenderStatus` → api.test + rights.test (404 inconnu, 410 révélé/expiré/poubelle).

## 5. Vérification onAuthenticate / crossws

**Résultat : les deux sont exercés en mode attaché sur le `http.Server` partagé.**
`collab.attachUpgrade(app.server)` branche un upgrade `crossws` sur le même serveur HTTP que Fastify ;
Hocuspocus reçoit le payload d'authentification complet (`{token, instance, request, connectionConfig,
requestHeaders, requestParameters, socketId, context, providerVersion, documentName}`) et `onAuthenticate`
mute `payload.connectionConfig.readOnly` selon le scope. Preuves (collab.test.ts, 9 tests) :

1. authentification par **cookie de session** → convergence A→B puis B→A ;
2. authentification par **jeton de partage** → scope annoncé `readonly` (invité) vs `read-write` (owner) ;
3. invité read-only : les mises à jour du client sont rejetées côté serveur ;
4. échecs : jeton inconnu / sans session → 4401, sans droit → 4403, document inconnu → 4404
   (fermeture `connection.webSocket.close(code)` **puis** throw — sémantique vérifiée dans Hocuspocus 4.10.0) ;
5. **révocation à chaud** : publish Redis `share:revoked:<shareId>` → la connexion invité existante est coupée
   en 4410 sans reconnexion ;
6. message binaire > 1 MiB → 4411 ;
7. awareness : pseudo/couleur stampés côté serveur (le client ne peut pas usurper) ;
8. persistance : `yjs_state` + `content_md` en base, rechargement à la reconnexion.

Format filaire de l'auth vérifié contre `@hocuspocus/provider` 4.10.0 : première trame
`varString(documentName) + varUint(2) + varUint(0) + varString(token)` ; réponse serveur
`varString(address) + varUint(2) + varUint(AuthMessageType)` avec scope `readonly`/`read-write`.

## 6. Divergences au contrat et notes d'implémentation

- **D1 — `resultUrl` hors OpenAPI.** Le schéma `RenderStatus.resultUrl` pointe vers
  `…/renders/{jobId}/result`, mais aucun chemin de ce genre n'existe dans `openapi.yaml`. Deux routes
  auxiliaires ont été ajoutées : `GET /api/documents/{id}/renders/{jobId}/result` et
  `GET /api/s/{token}/renders/{jobId}/result`, avec gardes « nom nu » (le `jobId` du chemin est ré-encodé,
  `result_path` ne peut contenir ni `/` ni `..`, sinon 404) — aucun chemin absolu fugacé. À intégrer au contrat.
- **D2 — Upload assets : schéma `Asset` singulier.** Le contrat accepte jusqu'à 10 fichiers par
  téléversement (data-model §3) mais la réponse est un `Asset` unique. Choix : traiter tous les fichiers et
  **retourner le premier** (les autres sont créés). Ambiguïté à trancher dans le contrat (tableau ou 1 fichier).
- **D3 — Schéma CSRF.** `@fastify/csrf-protection` en double-submit : cookie `_csrf` (secret aléatoire,
  lisible par JS) + jeton dérivé HMAC (`CSRF_SECRET`) renvoyé dans l'en-tête `x-csrf-token` sur **chaque**
  réponse `/api` ; vérification manuelle via hook `onRequest` pour les méthodes mutantes ; `/api/s/*` exempté.
  Conséquence documentée : la **première requête mutante** d'un client neuf renvoie 403, mais ce 403 porte
  `Set-Cookie` + `x-csrf-token` → un simple retry passe (modélisé par le helper `bootCsrf` des tests).
  Validité des jetons : illimitée (défaut de la lib).
- **D4 — health : 503 ajouté.** Le contrat ne décrit que le 200 ; l'implémentation renvoie 503 si `db` ou
  `redis` est en échec (sonde utile aux orchestrateurs). Extension additive, sans break.
- **D5 — Valeurs par défaut Hocuspocus épinglées explicitement** sur les valeurs du contrat
  (taille de message 1 MiB, délais, debounce de sauvegarde, etc.) plutôt que de compter sur les défauts de la lib.
- **D6 — `@hocuspocus/extension-database` inutilisé (dette).** Le contrat impose
  `Y.encodeStateAsUpdateV2`, or l'extension décode via `Y.applyUpdate` (V1) → documents silencieusement vides.
  Remplacée par des hooks de premier niveau `onLoadDocument` (`applyUpdateV2`) + `onStoreDocument`
  (`encodeStateAsUpdateV2` + `getText` pour `content_md`). La dépendance reste dans `package.json` : à retirer.
  Note yjs 13.6.33 : `doc.get(name)` renvoie un `AbstractType` brut — lire le contenu via `doc.getText(name)`.
- **D7 — Parité d'environnement `docker-compose.yml` (rien à éditer).** Toutes les variables fournies au
  service `server` par le compose sont lues par `config.ts` (`NODE_ENV, PORT, PUBLIC_URL, ALLOWED_ORIGINS,
  DATABASE_URL, REDIS_URL, CSRF_SECRET, SESSION_TTL_SEC, ARGON2_*, RENDER_*, RATE_LIMIT_*, UPLOADS_DIR,
  RESULTS_DIR`) ; `STATIC_DIR=/app/public` est fourni par `infra/server.Dockerfile` (ENV) et lu par la config.
  Côté `worker` : le compose fournit `RENDER_TIMEOUT_MS/RENDER_MAX_*` que le worker **ignore** — les limites
  sont portées par le payload du job (posées par le server à l'`queue.add`). Divergence cosmétique, à nettoyer
  côté INFRA ou à assumer.
- **D8 — `typecheck` racine cassée.** Le script racine `typecheck: tsc -b` n'a pas de `tsconfig.json`
  racine (seul `tsconfig.base.json` existe) → échec à la racine. Chaque workspace a le sien
  (`server`: `typecheck` via `tsconfig.test.json`). Dette Phase 3 : ajouter un `tsconfig.json` racine avec
  project references.

## 7. Dettes Phase 3

1. Retirer la dépendance `@hocuspocus/extension-database` (D6).
2. `tsconfig.json` racine avec project references pour le script `typecheck` racine (D8).
3. Convention front « cookie brut » (fallback sans CSRF pour les appels `/api/s/*`) à figer avec FRONT.
4. Nettoyer les variables `RENDER_*` du service worker dans le compose, ou les consommer (D7).
5. Décision contrat sur l'upload multi-fichiers (D2) et l'intégration des routes `…/result` (D1).

## 8. Reproduction

```bash
# Conteneurs de test (ou réutilisation de ceux de docker-compose)
podman run -d --name nb-pg -e POSTGRES_USER=notebook -e POSTGRES_PASSWORD=dev \
  -e POSTGRES_DB=notebook -p 5432:5432 docker.io/library/postgres:18-alpine
podman run -d --name nb-redis -p 6379:6379 docker.io/library/redis:8-alpine

# Tests (Postgres 18 + Redis 8 réels ; la suite utilise redis db 15)
npm test --workspace @notebook/server

# Builds
npm run build --workspace @notebook/server   # → server/dist/index.js
npm run build --workspace @notebook/worker   # → worker/dist/src/index.js
```

Variables de test : `TEST_DATABASE_URL` (défaut `postgres://notebook:dev@localhost:5432/notebook`),
`TEST_REDIS_URL` (défaut `redis://localhost:6379/15`). Suite séquentielle, timeout 60 s (test PDF 150 s —
compilation XeLaTeX via podman, image `docker.io/texlive/texlive:latest`).

## 9. Commits

| Hash | Contenu |
| --- | --- |
| `d0c2dcf` | feat(server) : socle — tsconfig, migration 001, config zod, db, lib |
| `dda4819` | feat(server) : auth + routes + collab + app/entrée |
| `7b8d4d4` | feat(worker) : entrée BullMQ |
| `4524384` | fix(worker) : import `loadEnv` (TS2305) |
| `d09fa77` | fix(server) : persistance Yjs V2 (hooks dédiés), 404 unique, content-type |
| `38174f8` | test(server) : suite Phase 2 (30 tests verts) |
| `4bad81a` | chore : package-lock (orchestrateur) |
| *(celui-ci)* | docs(server) : rapport Phase 2 |