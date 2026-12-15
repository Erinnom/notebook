# REPORT : Phase 2 (INFRA)

Date : 2026-12-15 · Périmètre : `infra/`, `docker-compose.yml`, `.env.example`
(en lecture seule : `server/`, `web/`, `worker/`, `contracts/`, `docs/`).

## 1. État : VERT

- `docker compose up --build --wait` démarre toute la stack depuis le dépôt
  (exigence produit « une commande »), healthchecks au vert.
- Images construites et validées : `notebook-server:phase2` (425 Mo) et
  `notebook-worker:phase2` (6,56 Go).
- Preuve worker : rendu réel PDF/HTML dans l'image construite (cibles tenues).
- E2E rendu via la stack complète : voir §6 (smoke compose).

## 2. Livraisons

| Fichier | Contenu |
| --- | --- |
| `infra/worker.Dockerfile` | texlive/texlive TL2026 épinglé par digest + pandoc 3.14 (tarball GitHub, sha256 vérifié au build) + worker compilé + entrée BullMQ ; non-root uid 10001 ; ENV de production alignés sur `worker/src/env.ts` ; healthcheck chaîne d'outils. |
| `infra/server.Dockerfile` | Multi-stage : build web (SPA), build server (tsc + `npm prune --omit=dev`), runtime node:26 non-root ; `STATIC_DIR=/app/public` ; healthcheck `/api/health` (200 attendu, 503 en échec db/redis) ; CMD `node server/dist/index.js`. |
| `infra/worker-entry.mjs` | Importe `dist/src/index.js` si l'entrée BullMQ existe, sinon veille. Avec `worker/src/index.ts` livré, l'entrée réelle est chargée. |
| `docker-compose.yml` | Voir §4. |
| `infra/Caddyfile` | Voir §5. |
| `infra/backup.sh` | `pg_dump -Fc` via le conteneur db + tar des volumes uploads/render-results via conteneur one-shot sur l'image postgres épinglée ; répertoire horodaté ; rotation `BACKUP_KEEP`. |
| `infra/ci/pipeline.yml` | GitHub Actions : checks (typecheck + tests, Postgres/Redis en services) → build des deux images → smoke compose + rendu E2E HTML/PDF réel avec la convention CSRF D3 (premier 403 puis retry unique). |
| `.env.example` | Toutes les variables (placeholders, aucun secret) : domaine/TLS, Postgres, Redis, session/Argon2, rendu, rate limit, sauvegardes. |

## 3. Épinglages par digest (preuve)

Tous vérifiés le 2026-12-14 par `podman inspect` + API registry (index
multi-arch, manifeste amd64 contrôlé). Les Dockerfiles les intègrent ; le
compose épingle caddy, postgres et redis.

| Image | Digest (index) | Version vérifiée |
| --- | --- | --- |
| `docker.io/texlive/texlive` | `sha256:4817e449593b3a0ae547200910a337721633926d5dbcd3116ec718e3be1f988d` | TL2026 : « XeTeX 3.141592653-2.6 ... TeX Live 2026 », base Debian forky/sid glibc 2.43 ; manifeste amd64 `sha256:eb82a407…5685dc`. |
| `docker.io/library/node:26-bookworm-slim` | `sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f` | v26.15.0. |
| `docker.io/library/postgres:18-alpine` | `sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58` | 18.7. |
| `docker.io/library/redis:8-alpine` | `sha256:784c64a831a6005c2f37c2a3442beb9713360aa91f4c8c89e85af2a0e8428c1d` | 8.12.2. |
| `docker.io/library/caddy:2.11.9-alpine` | `sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0` | 2.11.9. |

Pandoc 3.14 (tarball `pandoc-3.14-linux-amd64.tar.gz`, GitHub) :
sha256 `c5f4720cdefb3f7bdc5d07202ef579feef0d1370773c873804dd8fdaa8c4f1b8`,
revérifié à chaque build par le Dockerfile (échec du build si divergence).

## 4. docker-compose.yml (alignement architecture §6)

- Réseaux : `frontend` (caddy↔server), `backend` (server↔db, server↔redis),
  `render` (worker↔redis) en `internal: true` : le worker n'a aucune sortie
  Internet, seul Redis lui est joignable en réseau, plus ses volumes.
- Durcissement worker : `read_only: true`, tmpfs `/workspace` (512 Mo),
  `cap_drop: [ALL]`, `no-new-privileges`, limites 2 CPU / 2 Go / 256 pids,
  utilisateur uid 10001 de l'image. Ni PostgreSQL, ni secrets applicatifs :
  uniquement `REDIS_URL`, `WORKER_CONCURRENCY` et les montages.
- Volumes nommés : `db-data`, `redis-data`, `uploads` (server rw / worker ro),
  `render-results` (worker rw / server ro), `fontconfig-cache`,
  `caddy-data`, `caddy-config`.
- `depends_on: condition: service_healthy` : server attend db+redis, worker
  attend redis, caddy attend server (healthcheck `/api/health`).
- `restart: unless-stopped` sur tous les services.
- Parité d'env server confirmée par BACKEND (D7) sans édition ; les `RENDER_*`
  du service worker ont été RETIRÉS (le worker les ignore : les limites
  voyagent dans le payload du job, D7) ; le reste des ENV worker vient de
  l'image (`STYLE_DIR=/app/worker/style`, `FILTERS_DIR`, `TEXMF_WORKER_CNF`,
  `LATEX_ENGINE=binary`, `XDG_CACHE_HOME=/var/cache`).

### Contraintes rootless découvertes (podman, hôte sans démon Docker)

- Un conteneur en uid 10001 ne peut PAS écrire sur un bind mount possédé par
  l'utilisateur hôte (uid 1000 apparaît 0 à l'intérieur) : le compose n'utilise
  que des **volumes nommés** pour les chemins écrits (ils héritent de la
  propriété de l'image à l'init) ; un bind mount nécessiterait `:U`.
- Les options tmpfs `uid=`/`gid=` sont rejetées par podman : le tmpfs
  `/workspace` porte `mode=1777` (sticky, écriturable par 10001).
- `sleep infinity` (containers de test) ignore SIGTERM : avertissements
  SIGKILL cosmétiques. L'entrée node du worker gère SIGTERM correctement.
- **postgres 18+** : le volume doit monter sur `/var/lib/postgresql` (et non
  `/var/lib/postgresql/data`) ; l'ancien montage fait échouer le conteneur au
  démarrage (docker-library/postgres PR #1259, messages de l'image). Corrigé
  dans le compose, volume recréé.
- **HEALTHCHECK non embarqué par buildah/buildx** : ni `docker build` (builder
  docker-container v0.35.2) ni `podman build` ne placent HEALTHCHECK dans la
  config de l'image (vérifié sur image témoin : présent dans l'historique
  `created_by`, absent de `.Config.Healthcheck`, conteneur sans état
  health). Conséquence : `depends_on: service_healthy` échoue avec « no
  healthcheck configured ». Correction : les healthchecks server et worker
  sont déclarés **au niveau compose** (mêmes tests que les Dockerfiles) ;
  les directives HEALTHCHECK des Dockerfile sont conservées (actives sous un
  vrai démon Docker) et commentées en conséquence.
- **Ports < 1024 non publiables en rootless** (rootlessport,
  `ip_unprivileged_port_start=1024`) : le compose rend les ports mappables
  (`HTTP_PORT`/`HTTPS_PORT`, défauts 80/443). Conséquence côté Caddy : la
  redirection automatique HTTP→HTTPS perd le port custom et imposerait 443 ;
  d'où `auto_https disable_redirects` + un **bloc `http://` explicite** (avec
  `disable_redirects`, Caddy n'écoute plus du tout sur :80, cf. issue
  caddyserver/caddy#3635, comportement attendu). Les deux schémas sont donc
  servis sur les ports mappés ; assumé et documenté dans le Caddyfile.

## 5. Caddyfile (final)

- Site : `{$SITE_ADDRESS:localhost}`. TLS : `tls {$ACME_EMAIL:internal}`.
- Deux blocs de site : HTTPS (`tls`) + HTTP en clair (`http://…`) avec un
  snippet `proxy` partagé. Motif : `auto_https disable_redirects` (nécessaire
  pour les ports mappés rootless) supprime l'écoute sur :80 (issue #3635) ;
  le bloc explicite la restaure. Conséquence assumée : pas de redirection
  automatique HTTP→HTTPS (documentée dans le Caddyfile).
- Formes TLS tranchées par `caddy validate` (image caddy épinglée) : variable
  absente (défaut Caddyfile), sentinel `internal` (passée par le compose quand
  `ACME_EMAIL` est vide, car une variable vide ne déclenche pas le repli
  Caddyfile et `tls` nu est invalide), email ACME réel.
- `encode zstd gzip`, `flush_interval -1` (SSE/streaming), proxy intégral vers
  `server:3000` (l'upgrade WebSocket `/collab` est natif), `X-Forwarded-For`
  et `X-Forwarded-Proto` conservés pour les rate limits.
- CSP alignée sur `web/REPORT-phase2.md` : `worker-src 'self' blob:` (pdfjs
  worker possibilitynel), `frame-src 'self'` (iframe `sandbox=""` en srcdoc de
  l'aperçu rapide, CSP propre portée par le contenu), `connect-src 'self' ws:
  wss:` (collab), aperçu fidèle en canvas pdfjs (pas de frame supplémentaire).

## 6. Preuve worker (dans l'image construite)

Commandes (podman rootless, image `notebook-worker:phase2`) :

```bash
podman run -d --name nb-proof --tmpfs "/workspace:size=512m,mode=1777" \
  -v "$PWD/worker/fixtures:/fixtures:ro" -v nb-proof-out:/out \
  -v nb-fontconfig-proof:/var/cache/fontconfig notebook-worker:phase2 sleep infinity
podman exec nb-proof node /app/worker/dist/src/cli.js \
  /fixtures/benchmark-10p.md --format pdf --runs 3 --out /out
podman exec nb-proof node /app/worker/dist/src/cli.js \
  /fixtures/benchmark-10p.md --format html --runs 3 --out /out
```

Résultats (`worker/fixtures/benchmark-10p.md`, 42 729 o, moteur binaire) :

| Format | Métrique | Résultat | Cible | Verdict |
| --- | --- | --- | --- | --- |
| PDF | médiane 3 runs | **3,44 s** (runs 3,44/3,36/3,59) | < 5 s | OK |
| PDF | artefact | `%PDF-1.7`, 64 000 o, **10 pages** (log xelatex : « Output written on output.pdf (10 pages). ») | 10 pages | OK |
| HTML | médiane 3 runs | **146 ms** (146/149/140) | < 300 ms | OK |
| HTML | artefact | 56 369 o, structure `<h1>/<table>/<style>` conforme | HTML | OK |

Coûts à froid quantifiés :
- premier run historique : 10,59 s (I/O page cache hôte, unique et non
  reproductible par conteneur : un conteneur neuf ultérieur retombe à 3,48 s) ;
- cache fontconfig froid (tmpfs vide, sans volume) : 8,00 s au premier run
  contre 3,49 s au second, et médiane 5,74 s sur 2 runs : le volume
  `fontconfig-cache` du compose est donc obligatoire (dette Phase 1 §3.7
  confirmée chiffrée).

Entrée BullMQ : le conteneur lancé sans Redis charge bien `dist/src/index.js`
(les messages `[worker] erreur :` proviennent de ses handlers) et tourne en
boucle de retry ioredis sans crash. Dans le compose, Redis est présent et
`service_healthy` avant le worker.

## 7. Smoke compose de bout en bout (2026-12-15, podman rootless)

Prérequis hôte : ports < 1024 non publiables en rootless ici et 8080 occupé :
`.env` mis à `HTTP_PORT=18080`, `HTTPS_PORT=18443`,
`PUBLIC_URL=http://localhost:18080` (sinon défauts 80/443). Conteneurs de
test BACKEND `nb-pg`/`nb-redis` arrêtés pendant l'épreuve, relancés après.

```bash
export DOCKER_HOST=unix:///run/user/1000/podman/podman.sock
docker compose up -d --build --wait     # exit 0, 34 s (images en cache)
bash worker/.tmp/smoke-e2e.sh
```

| Étape | Résultat |
| --- | --- |
| `docker compose up -d --build --wait` | **exit 0** ; 5 services, healthchecks db/redis/server/worker au vert (caddy sans healthcheck, démarré après server healthy). |
| `GET /api/health` via Caddy (HTTP :18080 et HTTPS :18443) | `{"status":"ok","db":"ok","redis":"ok"}`. |
| `POST /api/auth/register` (première mutation : 403 + retry, convention D3) | 201, utilisateur `smoke@example.org`. |
| `POST /api/documents` | 201, id `bfdcaddb-…`. |
| Rendu **HTML** (`POST …/render`, polling) | `done` en **1 s** (pandoc 109,7 ms, total 112,5 ms) ; artefact 11 840 o dans `render-results`, servi par `GET …/renders/{jobId}/result`. |
| Rendu **PDF** | `done` en **8 s** (latex 7 966 ms : premier PDF du volume fontconfig neuf, coût à froid déjà mesuré §6) ; artefact 18 611 o, `pageCount: 1`. |
| `GET …/export.pdf` | `%PDF-1.7`, 18 611 o. |
| Artefacts hors stack (volume `render-results`) | présents, propriétaire uid 10001 (worker) : `0f906ade-….html`, `c503124e-….pdf` ; `%PDF` vérifié. |
| `infra/backup.sh` (`BACKUP_KEEP=3`) | 0,9 s : `db.dump` (pg_restore : 40 entrées TOC), `uploads.tar.gz`, `render-results.tar.gz`, manifeste, rotation. |

Total du parcours API : ~10 s. Stack refermée (`docker compose down`, volumes
conservés) ; `nb-pg`/`nb-redis` relancés.

## 8. Divergences et dettes Phase 3

1. **Audit SECURITE** : le durcissement compose suit architecture §6, mais un
   audit dédié (seccomp, réseau, secrets) reste à planifier.
2. **Nettoyage D7 fait** : les `RENDER_*` du service worker ont été retirés du
   compose (décision INFRA : le worker les ignore, les limites sont dans le
   payload).
3. **Sentinel TLS** : la forme `tls {$ACME_EMAIL:internal}` impose que compose
   passe `internal` quand la variable est vide (Caddy n'accepte pas un
   argument vide). Documenté dans `.env.example` et le README.
4. **Routes `…/result` hors OpenAPI** (D1 BACKEND) : le proxy Caddy les couvre
   déjà (proxy intégral), à intégrer au contrat.
5. **`@hocuspocus/extension-database`** inutilisée (D6 BACKEND) : hors périmètre
   INFRA.
6. **CI** : le pipeline n'est pas encore exercé (pas de remote git) ; il
   reproduit exactement la procédure du smoke §7.
7. **pdfjs worker en prod** (dette FRONT §6.5) : `worker-src 'self' blob:`
   couvre le cas courant ; à revalider en navigateur réel.

## 9. Reproduction

```bash
export DOCKER_HOST=unix:///run/user/1000/podman/podman.sock   # podman rootless
cp .env.example .env                                          # facultatif
docker compose up --build --wait
curl -k https://localhost/api/health        # ou http://localhost:3000/api/health
infra/backup.sh                             # sauvegarde + rotation
```