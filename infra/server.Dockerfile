# syntax=docker/dockerfile:1
# ===========================================================================
# Notebook — image du server (Phase 2 INFRA) : Fastify (API + SPA statique)
# ET Hocuspocus (WS /collab), même process (contracts/architecture.md §1).
#
# Multi-stage : build web (SPA) → build server (tsc) → runtime node:26 non-root.
#
# Contexte de build : racine du dépôt.
#   DOCKER_HOST=unix:///run/user/1000/podman/podman.sock \
#   docker build -f infra/server.Dockerfile -t notebook-server .
#
# État au 2026-12-14 : server/ et web/ sont écrits en parallèle (BACKEND,
# FRONT). Tant que `tsc -b` n'a pas de code à compiler, les stages build
# échouent (consigné dans infra/REPORT-phase2.md) ; le Dockerfile est final
# et se buildera dès que les deux workspaces auront leur code.
# ===========================================================================

# ---------------------------------------------------------------------------
# Stage 1 — build web (SPA → web/dist)
# ---------------------------------------------------------------------------
FROM docker.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS web-build

WORKDIR /repo

# Manifestes uniquement (npm ci exige les workspaces déclarés à la racine).
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY worker/package.json ./worker/package.json

RUN npm ci --no-audit --no-fund

COPY web/ ./web/
RUN npm run build --workspace @notebook/web

# ---------------------------------------------------------------------------
# Stage 2 — build server (tsc) + dépendances de production
# ---------------------------------------------------------------------------
FROM docker.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS server-build

WORKDIR /repo

COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY worker/package.json ./worker/package.json

RUN npm ci --no-audit --no-fund

# Le server pourra importer les contrats (openapi.yaml etc.) s'il en a besoin.
COPY contracts/ ./contracts/
COPY server/ ./server/

RUN npm run build --workspace @notebook/server

# Ne conserve que les dépendances de production.
RUN npm prune --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------
# Stage 3 — runtime (node:26, non-root)
# ---------------------------------------------------------------------------
FROM docker.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f

# Utilisateur dédié non-root (même uid que le worker : cohérence des volumes).
RUN useradd --uid 10001 --create-home --shell /usr/sbin/nologin notebook \
    && mkdir -p /uploads /results \
    && chown -R notebook:notebook /uploads /results

WORKDIR /app

# Configuration par défaut (surchargeable en compose/.env).
# STATIC_DIR : racine de la SPA buildée (nom d'attente côté BACKEND, à
# confirmer ; consigné dans infra/REPORT-phase2.md).
ENV NODE_ENV=production \
    PORT=3000 \
    UPLOADS_DIR=/uploads \
    RESULTS_DIR=/results \
    STATIC_DIR=/app/public

# Dépendances de production (bullmq, ioredis, fastify, pg, argon2, …).
COPY --from=server-build --chown=notebook:notebook /repo/node_modules ./node_modules
# Application server : dist/ compilé + package.json + migrations/ (dès qu'elles
# existent) + src (inoffensif). Le tout est déjà propriétaire notebook.
COPY --from=server-build --chown=notebook:notebook /repo/server ./server
# SPA buildée, servie en statique par le server.
COPY --from=web-build --chown=notebook:notebook /repo/web/dist ./public

USER notebook

EXPOSE 3000

# Healthcheck : /api/health (contracts/openapi.yaml, opération « health »).
# NB : buildah/buildx n'embarquent pas HEALTHCHECK dans la config de l'image
# (vérifié 2026-12-15) ; docker-compose.yml redéclare le même test au niveau
# service, appliqué par podman compose.
# node:*-slim n'embarque pas curl : on passe par le fetch de Node.
HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=5 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server/dist/index.js"]