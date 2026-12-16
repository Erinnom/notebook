# Arborescence cible du dépôt

État : **ossature Phase 0** — les dossiers et contrats existent ; le code applicatif
est livré en Phase 1/2 par les sous-agents. Cette page décrit la structure visée.

```
notebook/
├── README.md                     # vue d'ensemble, démarrage, index des contrats
├── package.json                  # racine npm workspaces (web, server, worker)
├── tsconfig.base.json            # config TypeScript partagée
├── docker-compose.yml            # topologie (caddy, server, worker, db, redis)
├── .env.example                  # configuration d'exemple (placeholders)
├── .gitignore
│
├── contracts/                    # ── CONTRATS D'INTERFACE (figures) ──
│   ├── README.md                 # index + cycle de modification
│   ├── architecture.md
│   ├── data-model.md
│   ├── openapi.yaml
│   ├── websocket-protocol.md
│   └── render-job.md
│
├── docs/
│   ├── decisions.md              # ADR + épinglage des versions
│   └── arborescence.md           # ce fichier
│
├── worker/                       # ── RENDU ──
│   ├── package.json              # bullmq, ioredis (+ dev : tsx, vitest)
│   ├── Dockerfile → infra/worker.Dockerfile (contexte = racine)
│   ├── src/
│   │   ├── index.ts              # entrée worker BullMQ (files "render")
│   │   ├── cli.ts                # CLI Phase 1 : rendu + mesures de temps
│   │   ├── render.ts             # pipeline pandoc/latex (partagé CLI/tâche)
│   │   ├── env.ts                # lecture config worker (REDIS_URL, dirs…)
│   │   └── types.ts              # RenderJob / RenderResult (miroir du contrat)
│   ├── filters/                  # filtres Lua embarqués (images de l'worker)
│   │   ├── table.lua
│   │   ├── admonition.lua
│   │   ├── assets.lua
│   │   ├── callouts.lua          # filtre du template PDF (Erinnom/pdf-template)
│   │   ├── metadata.lua          # normalisation du frontmatter (accent, logos, \today)
│   │   ├── codealias.lua         # aliases de langages → noms canoniques
│   │   └── safety.lua
│   ├── style/
│   │   ├── themes/               # registre de thèmes PDF (clé frontmatter `theme:`)
│   │   │   ├── default/          # template.latex + template-style.sty (Erinnom/pdf-template)
│   │   │   └── sobre/            # thème monochrome + filters/sobre.lua
│   │   └── preview.css           # CSS d'aperçu HTML (pas de template HTML en v1)
│   ├── texmf/
│   │   └── texmf.cnf             # openin_any=p, openout_any=p
│   ├── fixtures/                 # documents de référence (tests + Phase 1)
│   │   └── reference.md
│   └── test/
│       ├── render.test.ts        # rendu HTML + PDF d'un doc de référence
│       └── timing.test.ts        # asserts de temps (cibles 300 ms / 5 s)
│
├── server/                       # ── BACKEND ──
│   ├── package.json              # fastify, hocuspocus, bullmq, pg, argon2…
│   ├── Dockerfile → infra/server.Dockerfile (contexte = racine)
│   ├── src/
│   │   ├── app.ts                # build Fastify (plugins, routes, statique SPA)
│   │   ├── index.ts              # bootstrap : http.Server + crossws + Hocuspocus
│   │   ├── config.ts             # lecture env (zod)
│   │   ├── db/
│   │   │   ├── pool.ts           # pg.Pool
│   │   │   ├── migrate.ts        # mini-migrateur (server/migrations)
│   │   │   └── queries/          # requêtes paramétrées par entité
│   │   ├── auth/
│   │   │   ├── sessions.ts       # création/vérification/révocation sessions
│   │   │   ├── password.ts       # Argon2id hash/verify
│   │   │   └── csrf.ts
│   │   ├── routes/               # un fichier par ressource (voir openapi.yaml)
│   │   │   ├── auth.ts
│   │   │   ├── documents.ts
│   │   │   ├── assets.ts
│   │   │   ├── shares.ts
│   │   │   ├── render.ts
│   │   │   └── guest.ts          # /api/s/{token}/…
│   │   ├── collab/
│   │   │   ├── hocuspocus.ts     # instance Hocuspocus + hooks (auth, store…)
│   │   │   ├── crossws.ts        # adapter crossws monté sur l'upgrade
│   │   │   ├── database-ext.ts   # extension-database → PostgreSQL (yjs_state)
│   │   │   └── awareness.ts      # stamping pseudo/couleur (beforeHandleAwareness)
│   │   ├── render/
│   │   │   ├── queue.ts          # producteur BullMQ (enqueue + événements)
│   │   │   └── results.ts        # lecture render-results, persistance render_jobs
│   │   └── lib/                  # erreurs, validation zod, rate-limit, etc.
│   ├── migrations/
│   │   └── 001_init.sql          # DDL (miroir de contracts/data-model.md)
│   └── test/
│       ├── rights.test.ts        # droits : owner, invité read, invité write, expiré/révoqué
│       ├── api.test.ts           # endpoints (supertest/light-my-request)
│       └── collab.test.ts        # auth WS, lecture seule, révocation
│
├── web/                          # ── FRONT ──
│   ├── package.json              # react, vite, codemirror, yjs, hocuspocus/provider…
│   ├── vite.config.ts            # dev server + proxy /api, /collab → :3000
│   ├── index.html
│   ├── src/
│   │   ├── main.tsx              # point d'entrée React
│   │   ├── router.tsx            # routage client (/ , /s/:token, /doc/:id…)
│   │   ├── api/                  # client REST typé (dérivé d'openapi.yaml)
│   │   ├── collab/
│   │   │   ├── provider.ts       # @hocuspocus/provider + awareness
│   │   │   └── ydoc.ts           # Y.Doc + bindings
│   │   ├── editor/
│   │   │   ├── MarkdownEditor.tsx    # CodeMirror 6 + y-codemirror.next
│   │   │   ├── cursors.ts            # décorations de curseurs (awareness)
│   │   │   └── markdown.ts           # config lang-markdown
│   │   ├── preview/
│   │   │   ├── QuickPreview.tsx      # iframe HTML (debounce 250 ms)
│   │   │   ├── FaithfulPreview.tsx   # iframe PDF.js (debounce 2 s + polling)
│   │   │   └── useRender.ts          # orchestration des deux aperçus
│   │   ├── pages/                # login, register, dashboard, doc, share-manage, guest
│   │   └── components/           # UI partagée
│   ├── public/
│   └── test/
│       ├── e2e-collab.test.ts    # 2 navigateurs convergent (y compris après coupure)
│       └── *.test.tsx            # tests de composants (vitest + testing-library)
│
├── infra/                        # ── INFRA ──
│   ├── Caddyfile                 # reverse proxy + TLS + en-têtes (ossature prête)
│   ├── server.Dockerfile         # multi-stage : build web → build server → node:26-slim
│   ├── worker.Dockerfile         # texlive/texlive (TL2026) + pandoc 3.14 + filtres + .sty
│   ├── compose.override.example.yml   # surcharges dev éventuelles
│   ├── backup.sh                 # pg_dump + tar uploads/render-results
│   └── ci/
│       └── pipeline.yml          # lint, tests, build images, smoke `docker compose up`
│
└── security/                     # ── SECURITE ──
    ├── README.md                 # périmètre, méthode, classification de gravité
    ├── reports/                  # rapports d'audit (phase 4), un par itération
    └── tests/                    # banc offensif reproductible
        ├── latex-file-read/      # preuve : lecture de fichiers via LaTeX
        ├── xss/                  # XSS dans l'aperçu HTML
        ├── idor/                 # IDOR sur les API (accès croisé documents)
        ├── ssrf/                 # SSRF (images, iframes)
        ├── dos/                  # déni de service (tailles, débit, compilations)
        └── readonly-bypass/      # contournement du lecture seule invité
```

## Convention de nommage

- Dossiers : `kebab-case`. Fichiers de code : `kebab-case.ts` / `.tsx`.
- Migrations : `NNN_description.sql` (numérotation incrémentale).
- Tests : côté à côté dans `test/`, ou `*.test.ts` à côté de la source pour le front.
- Commits : `feat|fix|chore|test|docs|contrat(<portée>): <message>` — petits, explicites.