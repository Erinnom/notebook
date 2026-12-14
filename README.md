# Notebook — Markdown collaboratif auto-hébergeable

> **Projet en Phase 0** : les contrats d'interface sont rédigés (`contracts/`) et
> **en attente de validation**. Le code applicative arrive en Phase 1/2 par sous-agents.

Notebook en ligne : édition Markdown multi-utilisateur temps réel (curseurs visibles),
comptes et documents, partage par lien (invités en lecture/écriture, révocable, avec
expiration), export PDF stylé par un fichier LaTeX `.sty`, aperçus « rapide » (HTML) et
« fidèle » (PDF via PDF.js).

## Stack

Front React/Vite/CodeMirror 6/Yjs · collab Hocuspocus · API Node/Fastify ·
PostgreSQL · Redis + BullMQ · rendu pandoc + filtres Lua + XeLaTeX · Docker Compose + Caddy.
Versions épinglées : [`docs/decisions.md`](docs/decisions.md).

## Arborescence

```
notebook/
├── contracts/            # CONTRATS D'INTERFACE (Phase 0) — figurents pour les sous-agents
│   ├── architecture.md
│   ├── data-model.md
│   ├── openapi.yaml
│   ├── websocket-protocol.md
│   └── render-job.md
├── docs/
│   ├── decisions.md      # ADR + épinglage des versions
│   └── arborescence.md   # structure cible détaillée
├── worker/               # RENDU   — pipeline pandoc/Lua/.sty, worker BullMQ, CLI Phase 1
├── server/               # BACKEND — API Fastify, comptes, docs, partages, Hocuspocus
├── web/                  # FRONT   — éditeur, collab, aperçus, écrans compte/partage
├── infra/                # INFRA   — Dockerfiles, compose, réseaux, Caddyfile, sauvegardes, CI
├── security/             # SECURITE— revue + tests offensifs (ne corrige pas)
├── docker-compose.yml
├── .env.example
└── package.json          # racine npm workspaces
```

Détail complet : [`docs/arborescence.md`](docs/arborescence.md).

## Démarrer (une commande, une fois le code en place)

```bash
cp .env.example .env       # puis renseigner les mots de passe / domaines
docker compose up --build
```

- Application : `https://<PUBLIC_URL>` (via Caddy).
- API : `/api/*` · Collaboration (WS) : `/collab`.

> En Phase 0, `docker compose up` échouera encore (Dockerfiles et code à venir) ; le
> compose documente la topologie cible.

## Development (hors Docker, une fois les workspaces amorcés)

```bash
npm install                # installe les workspaces web/server/worker
npm run dev -w server      # API + Hocuspocus sur :3000
npm run dev -w web         # Vite sur :5173 (proxy /api et /collab vers :3000)
```

## Contrats

Les sous-agents travaillent **d'après les contrats** et ne les modifient pas : ils
demandent, l'orchestrateur arbitre. Voir [`contracts/`](contracts/).

| Contrat | Fichier |
|---------|---------|
| Architecture, services, flux, isolation | `contracts/architecture.md` |
| Modèle de données (DDL, règles) | `contracts/data-model.md` |
| API REST (OpenAPI 3.1) | `contracts/openapi.yaml` |
| Protocole WebSocket `/collab` | `contracts/websocket-protocol.md` |
| Tâches de rendu (payload/résultat/sécurité) | `contracts/render-job.md` |
| Décisions + versions épinglées | `docs/decisions.md` |

## Sécurité (rappel)

Tout contenu utilisateur est hostile. Le worker de rendu est isolé (non-root, FS lecture
seule, sans réseau sortant, limites CPU/mém/PID/durée, ni base ni secrets). LaTeX en
mode restreint, Pandoc `--sandbox` sans `raw_tex`/`raw_attribute`, filtres Lua, HTML
assaini + CSP stricte, Argon2id, cookies `HttpOnly/Secure/SameSite`, CSRF, jetons de
partage ≥ 128 bits hachés, WS authentifié + lecture seule imposée côté serveur.