# Notebook

**Version actuelle : V1.1.5** — voir `CHANGELOG.md`.

Éditeur de documents collaboratif, auto-hébergeable, orienté Markdown.
Un owner crée un document, partage un lien (lecture ou écriture), les invités
éditent en temps réel sans compte ; les rendus HTML (aperçu rapide) et PDF
(aperçu fidèle + export) sont produits par un worker isolé.

## Licence

**PolyForm Shield License 1.0.0** — texte intégral : [LICENSE](LICENSE).

Usage libre pour un but personnel, la recherche, l'enseignement et
l'usage interne d'une organisation. En revanche, fournir un produit ou un
service en concurrence avec Notebook (éditeur Markdown collaboratif, y compris
en SaaS) constitue un usage commercial : il requiert une licence distincte
clause *Noncompete* de la PolyForm Shield.

## Architecture

```
Navigateur ──HTTP/WS──> Caddy ──> server (Fastify : API + SPA + WS Hocuspocus)
                                     │            │
                                     ▼            ▼
                                 PostgreSQL      Redis (BullMQ + rate-limit)
                                     │            │
                                     ▼            ▼
                              (hooks Hocuspocus)  worker (pandoc + LaTeX, isolé)
```

Quatre conteneurs applicatifs (définis par `docker-compose.yml`) :

| Service | Rôle | Réseau |
|---------|------|--------|
| `db` | PostgreSQL 18 : users, sessions, documents, partages, `yjs_state` | interne (+ port publié pour debug) |
| `redis` | BullMQ (file de rendu) + rate-limit | interne (+ port publié) |
| `server` | API REST + SPA React servie statiquement + WS `/collab` | `frontend` (Caddy) et `backend` |
| `worker` | pandoc + engine LaTeX (podman) ; aucune DB, aucun cookie | `backend` |

Détails et justifications : `contracts/architecture.md` ; décisions :
`docs/decisions.md` ; rapports par phase : `worker/REPORT-phase2.md`,
`server/REPORT-phase2.md`, `web/REPORT-phase2.md`, `infra/REPORT-phase2.md`,
`REPORT-phase3.md`.

## Prérequis

- Docker (ou Podman rootless avec `DOCKER_HOST` pointé sur son socket) et le
  plugin compose ;
- Node.js ≥ 26 et npm ≥ 11 (pour les tests hors conteneurs) ;
- pour lancer les rendus PDF en local hors conteneur : podman + une image
  `docker.io/texlive/texlive:latest` (le worker la détecte au démarrage).

## Démarrage rapide

```bash
# 1. configuration (tous les défauts fonctionnent en local ; ajuster
#    POSTGRES_PASSWORD et CSRF_SECRET pour exposer l'application)
cp .env.example .env

# 2. construction + démarrage (build prod servis par le server)
DOCKER_HOST=unix:///run/user/1000/podman/podman.sock \
  docker compose up -d --build --wait

# 3. l'application
#    http://localhost:${HTTP_PORT:-80}   (Caddy publie 80/443 par défaut)
#    health : curl http://localhost:${HTTP_PORT:-80}/api/health
```

Ports : `HTTP_PORT` / `HTTPS_PORT` (défauts 80/443 ; sur un hôte rootless dont
`net.ipv4.ip_unprivileged_port_start=1024`, passer par ex. 8080/8443),
`POSTGRES_PORT` / `REDIS_PORT` (défauts 5432/6379, exposés pour le debug).

## Sauvegardes

```bash
./infra/backup.sh                              # pg_dump + tar uploads/résultats, rotation
BACKUP_DIR=/chemin BACKUP_KEEP=30 ./infra/backup.sh
```

Détails : `infra/README.md` et `infra/REPORT-phase2.md`.

## Mode air-gap

L'application fonctionne **sans connexion Internet** : le worker (rendu) et
le serveur LanguageTool (orthographe, décision D19) sont sur des réseaux
internes sans sortie. Seule la première construction/initialisation nécessite
un accès au registre d'images.

Sur une machine **connectée**, récupérer les images (celles du compose :
Caddy, PostgreSQL, Redis, LanguageTool — les images server/worker sont
construites localement) :

```bash
docker compose pull caddy db redis languagetool
docker save -o notebook-images.tar \
  docker.io/library/caddy:2.11.9-alpine \
  docker.io/library/postgres:18-alpine \
  docker.io/library/redis:8-alpine \
  docker.io/erikvl87/languagetool:6.8-dockerupdate-1
```

Transférer le fichier sur la machine **isolée**, puis :

```bash
docker load -i notebook-images.tar
docker compose up -d --build --wait
```

Vérifier que l'orthographe est disponible (sonde publique, D19) :

```bash
curl -s http://localhost:${HTTP_PORT:-80}/api/health   # "spellcheck": "ok"
```

Sans l'image LanguageTool, la stack démarre quand même : la vérification
d'orthographe se dégrade gracieusement (`"spellcheck": "down"`, l'édition
continue sans squiggles).

## Tests

Les suites s'exécutent depuis la racine :

```bash
npm run typecheck                      # tsc -b sur les 4 workspaces
npm run test --workspace=worker        # 26 tests (rendu, filtres, benchmarks)
npm run test --workspace=server        # 34 tests (API + rendu E2E réel + rate-limit)
npm run test --workspace=web           # 18 tests (vitest + jsdom)
npm run build                          # web buildé, server/worker compilés (--if-present)

# E2E navigateur (Playwright, chromium) contre la stack compose :
docker compose up -d --build --wait
npx playwright install chromium        # première fois seulement
PUBLIC_URL=http://localhost npm run test --workspace=e2e   # 7 tests ; adapter le port si HTTP_PORT ≠ 80
```

L'E2E attend la stack sur `${PUBLIC_URL}` et crée ses propres
comptes/documents (`alice-<horodatage>@example.test`, préfixe horodaté), sans
toucher aux données existantes.

## Structure

```
contracts/     openapi.yaml, render-job.md, data-model.md, architecture.md,
               websocket-protocol.md
docs/          decisions.md, arborescence.md
server/        API Fastify + SPA statique + WS Hocuspocus (src/, test/)
web/           SPA React (src/, test/)
worker/        pipeline de rendu pandoc/LaTeX (src/, test/, fixtures/)
infra/         images, Caddyfile, backup.sh, CI, rapports
e2e/           parcours utilisateur Playwright (chromium)
```