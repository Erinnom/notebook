# Architecture — Notebook Markdown collaboratif

Statut : **Phase 0 — contrat, en attente de validation.**
Dernière mise à jour : 2026-12-14.

## 1. Vue d'ensemble

Application web auto-hébergeable : notebooks Markdown collaboratifs en temps réel,
export PDF stylé, liens de partage invités. Monorepo unique, cinq services Docker.

```
                        Internet
                           │
                     ┌─────▼─────┐
                     │   Caddy   │  TLS, reverse proxy, CSP, headers
                     └─────┬─────┘
              /  (SPA)     │     /api/*  +  /collab (WS upgrade)
        ┌──────────────────┼───────────────────────┐
        │                  │                       │
        ▼                  ▼                       ▼
┌───────────────┐  ┌───────────────┐      ┌────────────────┐
│  server       │  │  server       │      │  worker        │
│  Fastify :3000│  │  (même proc)  │      │  BullMQ worker │
│  + static SPA │  │  Hocuspocus   │      │  pandoc+xelatex│
│               │  │  WS /collab   │      │  (isolé)       │
└──────┬────┬───┘  └──────┬────────┘      └───┬────────┬───┘
       │    │             │                   │        │
       ▼    ▼             ▼                   ▼        ▼
   PostgreSQL         PostgreSQL          Redis    volumes:
   (données,          (yjs_state via      (BullMQ  uploads (ro),
   sessions,           hooks Hocuspocus   + rate   render-results
   partages)           onStoreDocument)   limit)   (rw worker, ro server)
```

### Services (docker compose)

| Service    | Image                    | Rôle                                                        |
|------------|--------------------------|-------------------------------------------------------------|
| `caddy`    | `caddy:2.11.9-alpine`    | Point d'entrée 80/443, TLS interne, proxy `/api` et `/collab`, sert les security headers + CSP |
| `server`   | build multi-stage        | Fastify (API + SPA statique) **et** Hocuspocus (WS `/collab`) attaché via crossws sur le `upgrade` du même serveur HTTP |
| `worker`   | build dédié              | BullMQ worker : pandoc + filtres Lua + XeLaTeX. Isolé (voir §6) |
| `db`       | `postgres:18-alpine`     | Données applicatives + état Yjs                              |
| `redis`    | `redis:8-alpine`         | File BullMQ, rate limiting, (verrous)                        |

Volumes nommés : `db-data`, `redis-data`, `uploads` (server rw / worker ro),
`render-results` (worker rw / server ro), `worker-tmp` (tmpfs, par tâche).

### Pourquoi un seul process `server` (Fastify + Hocuspocus)

- Hocuspocus v4 est conçu pour s'attacher à un serveur HTTP existant
  (`new Hocuspocus({...})` puis `handleConnection()` ; adapter `crossws/adapters/node`
  monté sur l'événement `upgrade`). Pas besoin d'un second service ni d'un port de plus.
- L'authentification WS et l'authentification API partagent exactement le même code
  (sessions en cookie, table `sessions`) : pas de double mécanisme, pas de secret à
  partager entre services.
- Une seule image applicative à builder et versionner. Le worker reste séparé pour
  l'isolation (LaTeX hostile), pas pour la collaboration.

## 2. Composants

### 2.1 `server` (BACKEND)

- **Fastify 5** : API REST (`/api/*`, voir `contracts/openapi.yaml`), cookies de
  session, CSRF, rate limiting, upload d'images, distribution de la SPA (`@fastify/static`,
  fallback `index.html` pour le routage client).
- **Couche projets** (décision D16) : `/api/projects` (lister/créer/renommer/supprimer)
  et rattachement des documents (`documents.project_id`, création avec projet
  explicite ou défaut « Mes documents » créé à la demande, déplacement via
  `PATCH /api/documents/:id`) ; la suppression d'un projet supprime son contenu
  en cascade (documents, images, jobs de rendu, partages — data-model §2.6).
- **Hocuspocus 4** (mode attaché, crossws) : synchronisation Yjs temps réel sur `/collab`,
  Awareness (curseurs), persistance `yjs_state` via les hooks de premier niveau
  `onLoadDocument` (`applyUpdateV2`) / `onStoreDocument` (`encodeStateAsUpdateV2` +
  `getText` pour `content_md`) sur PostgreSQL — l'extension `@hocuspocus/extension-database`
  décode en V1 et est écartée (server/REPORT-phase2.md D6) ; `connection.readOnly` natif
  pour les partages lecture, `beforeHandleMessage`/`onTokenSync` pour
  expiration/révocation à chaud (voir `contracts/websocket-protocol.md`).
- **Producteur BullMQ** : met en file les tâches de rendu (`contracts/render-job.md`).
  Le server n'exécute jamais pandoc lui-même.
- **Résolveur d'images distantes** (décision D15) : à l'enqueue d'un rendu, télécharge
  les images `https://` référencées dans le markdown (bornes : 5 MiO/image, ~10 s/saut,
  ≤ 3 redirections, ≤ 50 URLs/job ; contrôle SSRF des adresses résolues), les stocke
  comme assets (`uploads/<document_id>/…` + ligne `assets`, id déterministe par
  (document, URL) → réutilisées sans re-téléchargement) et réécrit le markdown DU JOB
  en `asset:<id>` — le worker n'ayant pas de réseau sortant (§6). Le document stocké
  n'est jamais réécrit ; un échec de téléchargement laisse l'URL telle quelle
  (placeholder côté worker) sans faire échouer le rendu
  (`server/src/render/remote-images.ts`, contrat `render-job.md` §8.1).
- **Lecteur des résultats** : lit `render-results/<jobId>.{pdf,html}` après achèvement
  de la tâche et les sert au front (ou les copie dans `uploads` pour conservation).

### 2.2 `worker` (RENDU)

- Worker BullMQ (file unique `render` ; priorités : HTML = 1, PDF = 2 — voir §5).
- Pour chaque tâche : répertoire de travail dédié (`worker-tmp/<jobId>/`), écriture de
  l'entrée, exécution pandoc → (PDF : XeLaTeX ; HTML : sortie directe), écriture du
  résultat dans `render-results/`, nettoyage.
- Filtres Lua embarqués (`worker/filters/table.lua`, `worker/filters/admonition.lua`,
  `worker/filters/callouts.lua`…), registre de thèmes PDF
  (`worker/style/themes/<slug>/template.latex` + `template-style.sty` +
  `filters/*.lua` ; le thème `default` est repris du dépôt Erinnom/pdf-template —
  cf. décisions D13/D14), sélectionné par la clé frontmatter `theme:` ;
  CSS d'aperçu embarqué (`worker/style/preview.css`). Les
  utilisateurs ne téléversent ni `.sty` ni filtres en v1.
- CLI de développement (`npx tsx worker/src/cli.ts <fichier.md>`) : même pipeline
  qu'en tâche, utilisé par la Phase 1 pour les mesures de temps.

### 2.3 `web` (FRONT)

- SPA React/Vite servie par le `server` (production) ou Vite dev server (développement,
  proxy `/api` + `/collab` vers `:3000`).
- Éditeur CodeMirror 6 + `y-codemirror.next` + Awareness (curseurs nommés colorés).
- Provider `@hocuspocus/provider` (token = jeton de partage pour les invités ; cookie de
  session pour les utilisateurs).
- Aperçu « rapide » : requête debouncée (~250 ms) → API → HTML assaini affiché dans une
  iframe à CSP stricte ; le CSS `preview.css` imite le rendu du `.sty`.
- Aperçu « fidèle » : après 2 s d'inactivité, requête de compilation PDF ; polling du
  statut (1 s, plafond 120 — `contracts/render-job.md` §10) ; affichage via `pdfjs-dist`
  rendu en **canvas** dans un conteneur piloté impérativement (pas de seconde iframe —
  cf. §3.3 et web/REPORT-phase2.md).
- Écrans : inscription/connexion, liste de documents, édition, arborescence
  latérale (« Projet » → documents de l'utilisateur → images du document
  ouvert ; `GET /api/documents/{id}/assets`, openapi `listDocumentAssets`),
  gestion des partages (création/révocation lien, rôle, expiration), page
  publique `/s/<token>` pour invités (section Images uniquement).

### 2.4 `infra` (INFRA)

- `docker-compose.yml` à la racine (services ci-dessus), `.env.example`, `Caddyfile`.
- Dockerfiles : `server` (multi-stage : build web → build server → runtime node:26-slim),
  `worker` (base texlive + pandoc épinglé + filtres + `.sty`).
- Réseaux : `frontend` (caddy↔server), `backend` (server↔db, server↔redis,
  worker↔redis), `render` (worker↔volumes uniquement ; **worker sans sortie Internet**).
- Sauvegardes : script `pg_dump` cronifié + volumes `uploads`/`render-results`.
- CI : lint, tests unitaires/intégration, build des images, `docker compose up` de fumée.

### 2.5 `security` (SECURITE)

- Revue indépendante du code des autres dossiers + banc d'essais offensif
  (`security/tests/`) : lecture de fichiers via LaTeX, XSS dans l'aperçu HTML, IDOR sur
  les API, SSRF, déni de service (tailles, rate limits), contournement du lecture seule.
- Ne corrige pas : produit un rapport classé par gravité avec preuve reproductible.

## 3. Flux de données

### 3.1 Collaboration temps réel

1. Le client ouvre `wss://…/collab` (upgrade proxifié par Caddy, cookie de session
   transmis ; ou `?token=<share>` pour un invité).
2. crossws → `hocuspocus.handleConnection()` → hook `onAuthenticate` : validation
   cookie/session ou jeton de partage, vérification du droit sur le document,
   positionnement de `connection.readOnly`, retour du contexte `{kind, actorId, role,
   expiresAt}` (voir protocole WS).
3. Synchronisation Yjs binaire (y-protocols/sync) + Awareness (curseurs).
4. Persistance : `onStoreDocument` (débounce Hocuspocus) → `documents.yjs_state`
   (binaire Y.Doc complet, jamais du JSON : l'historique CRDT doit être préservé).

### 3.2 Aperçu rapide (cible < 300 ms après la frappe)

1. Frappe → CodeMirror/Yjs (diffusion immédiate aux pairs).
2. Debounce 250 ms → `POST /api/documents/{id}/render {format:"html"}` (le markdown
   courant est envoyé par le client ; pas de relecture serveur de l'état Yjs).
3. Le server enregistre la tâche sur la file `render` (priorité 1) — après résolution
   des images distantes du markdown (téléchargement borné + SSRF, décision D15,
   `render-job.md` §8.1) — ou, selon la mesure Phase 1, la traite en direct (D6).
4. Le worker exécute `pandoc -t html` + filtres Lua, écrit `render-results/<jobId>.html`.
5. Le server sert le fichier tel quel (`GET …/renders/{jobId}/result`) : l'assainissement
   vient des filtres Lua du worker + de l'iframe sandboxée à CSP stricte côté front
   (décision D11) ; le front l'injecte dans l'iframe d'aperçu avec le CSS `preview.css`.

### 3.3 Aperçu fidèle (cible < 5 s pour 10 pages)

1. 2 s d'inactivité → `POST /api/documents/{id}/render {format:"pdf"}` → `{jobId}`.
2. Worker : pandoc → LaTeX (filtres Lua) → XeLaTeX (`-no-shell-escape`,
   `openin_any=p`, `openout_any=p`) → `render-results/<jobId>.pdf`.
3. Le front police `GET /api/documents/{id}/renders/{jobId}` (1 s, plafond 120
   essais — `contracts/render-job.md` §10) tant que `status=queued|running`, puis
   affiche le PDF via `pdfjs-dist` rendu en canvas quand `status=done`
   (résultat servi par `GET …/renders/{jobId}/result`).
4. Le server valide le PDF (taille, signature `%PDF`) et peut le conserver
   (`documents.latest_pdf_job_id`) pour le téléchargement.

### 3.4 Partage invité

1. Le propriétaire crée un lien : `POST /api/documents/{id}/shares {role, expiresAt}` →
   jeton aléatoire ≥ 128 bits généré côté server, retourné une seule fois, stocké haché
   (SHA-256) en base.
2. L'invité ouvre `/s/<jeton>` : le front appelle `GET /api/s/{token}` (public,
   rate-limité) → métadonnées du document + rôle + expiration. L'invité choisit
   un pseudo (stocké en sessionStorage + Awareness).
3. Le front ouvre `/collab` avec `?token=<jeton>` ; `onAuthenticate` valide et applique
   le rôle (`readOnly` si lecture).
4. Révocation : `DELETE /api/documents/{id}/shares/{shareId}` → `revoked_at` ; les
   connexions concernées sont coupées à chaud (`beforeHandleMessage` rejette, voir
   protocole WS).

## 4. Modèle de données

Détail complet (DDL, index, contraintes) : `contracts/data-model.md`. Résumé :

- `users` — comptes (email unique, hash Argon2id, pseudo).
- `sessions` — jetons de session opaques hachés, expiration glissante.
- `documents` — métadonnées + `yjs_state BYTEA` (source de vérité binaire Y.Doc).
- `shares` — liens de partage (token haché, rôle read/write, expiration, révocation).
- `assets` — images téléversées (empreinte SHA-256, mime validé, taille bornée).
- `render_jobs` — suivi des tâches de rendu (statut, chemins, temps mesurés).

## 5. Files de tâches

- Une file BullMQ `render` (priorités : HTML = 1, PDF = 2), consommée par le
  worker avec `concurrency` configurable (défaut 2 par conteneur).
- Payload : `contracts/render-job.md`. Résultats : volumes + valeur de retour BullMQ
  (statut, chemins, temps). Pas de base ni de secrets côté worker.
- Retries : 1 tentative, puis `failed` (pas de retry infini sur du contenu hostile).
- `removeOnComplete: 500`, `removeOnFail: 500` (bornes Redis).

## 6. Isolation du worker (exigence non négociable, rappel)

- Conteneur dédié : utilisateur non-root (`uid 10001`), `read_only: true`,
  `tmpfs /workspace` (taille bornée), `cap_drop: [ALL]`, `no-new-privileges`,
  seccomp par défaut.
- **Pas de réseau sortant** : réseau Docker interne sans passerelle ; seul joignable :
  Redis (file) et les volumes partagés.
- Limites : `cpus: 2`, `mem_limit: 2g`, `pids_limit: 256`, durée max de tâche
  (`timeout` job + `kill` hard-kill au-delà).
- Accès : ni PostgreSQL, ni variables de session/cookie, ni `.env` applicatif — uniquement
  la configuration de la file (URL Redis interne) et les mounts `uploads` (ro),
  `render-results` (rw), `worker-tmp`.
- LaTeX : `-no-shell-escape`, `openin_any=p`, `openout_any=p`, HOME vers le tmp de tâche.
- Pandoc : `--sandbox` (réutilise les protections fichier de pandoc ≥ 3.10) **et**
  retrait de `raw_tex`/`raw_attribute` de la chaîne de lecture/écriture, neutralisation
  du HTML brut (filtre Lua `safety.lua`, cf. `contracts/render-job.md` §6).
- Défense en profondeur : filtre LaTeX des commandes dangereuses (`\input`, `\include`,
  `\openin`, `\openout`, `\write`, `\catcode`, `\csname`, `\newcommand` arbitraire…)
  appliqué sur le flux mathématique et les blocs bruts — l'isolation reste la protection
  principale (voir `contracts/render-job.md` §Sécurité).

## 7. Décisions d'architecture (ADR condensés — détail dans `docs/decisions.md`)

| # | Décision | Motif |
|---|----------|-------|
| D1 | Monorepo npm workspaces, un repo | Cinq sous-agents sur contrats communs ; commits atomiques inter-dossiers |
| D2 | Hocuspocus attaché à Fastify (crossws) | Auth unifiée, un seul process, support officiel v4 |
| D3 | `yjs_state BYTEA` comme source de vérité | Exiger la préservation de l'historique CRDT (mise en garde doc Hocuspocus) ; `content_md` = snapshot dérivé pour export/recherche |
| D4 | Sessions opaques hachées en base (pas de JWT) | Révocation immédiate, CSRF contrôlé, pas de refresh token |
| D5 | Jetons de partage stockés hachés (SHA-256) | Fuite de base ≠ fuite de liens |
| D6 | Rendu 100 % worker (HTML inclus), repli documenté en process si la mesure Phase 1 > 300 ms | Isolation uniforme ; la cible de latence prime sur le dogme |
| D7 | Polling du statut de compilation (pas de push WS) v1 | Simplicité ; le push `render:done` par stateless message Hocuspocus est une amélioration triviale ultérieure |
| D8 | Redis 8 (AGPLv3) plutôt que Valkey | Stack imposée « Redis » ; Valkey reste un drop-in compatible si besoin |
| D9 | TypeScript 5.9 (pas 7) | Peer `typescript-eslint` < 6.1.0 ; écosystème outillage pas encore aligné sur TS 7 |
| D10 | npm workspaces (pas pnpm) | npm absent de la machine hôte mais présent dans toutes les images node ; un seul outil |

## 8. Risques principaux et mitigation

| Risque | Mitigation |
|--------|------------|
| Latence aperçu rapide > 300 ms (aller-retour file+volume) | Phase 1 : mesure CLI d'abord ; plan B : pandoc HTML en direct dans le process server (le contrat de rendu ne change pas) |
| TeX Live 2026 + pandoc = image lourde | Base `texlive/texlive:2026-full` épinglée par digest ; multi-stage ; cache CI |
| `onAuthenticate` en mode attaché crossws | Vérifié dans la doc v4 (hooks pilotés par messages) ; point de vérification explicite du brief BACKEND, repli : pré-authentification dans le hook `open` de crossws |
| Fuite LaTeX (écriture/lecture fichiers) | Isolation + `open*_any=p` + `-no-shell-escape` + filtre commandes + tests offensifs SECURITE |
| Dérive yjs_state / content_md | content_md régénéré exclusivement depuis le Y.Doc (débounce `onStoreDocument`) ; jamais l'inverse |