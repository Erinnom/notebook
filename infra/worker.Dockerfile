# syntax=docker/dockerfile:1
# ===========================================================================
# Notebook — image de rendu du worker (Phase 2 INFRA).
#
# Base : texlive/texlive (TeX Live 2026) épinglée par digest, + pandoc 3.14
# (tarball officiel GitHub, sha256 vérifié au build), + worker TS compilé.
#
# Contexte de build : racine du dépôt.
#   DOCKER_HOST=unix:///run/user/1000/podman/podman.sock \
#   docker build -f infra/worker.Dockerfile -t notebook-worker .
#
# Topologie (contracts/architecture.md §6) : utilisateur non-root uid 10001,
# FS en lecture seule (compose), tmpfs /workspace, réseau interne SANS sortie
# (compose), volumes uploads (ro), render-results (rw), cache fontconfig
# persistant (worker/REPORT-phase1.md §3.7).
# ===========================================================================

# ---------------------------------------------------------------------------
# Stage 1 — compilation TS du worker + dépendances de production + pandoc
# ---------------------------------------------------------------------------
FROM docker.io/library/node:26-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS build

WORKDIR /repo

# Manifestes uniquement (npm ci exige les workspaces déclarés à la racine).
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY worker/package.json ./worker/package.json

RUN npm ci --no-audit --no-fund

COPY worker/ ./worker/
RUN npm run build --workspace @notebook/worker

# Ne conserve que les dépendances de production (bullmq, ioredis, + celles
# des autres workspaces ; le worker n'en charge que bullmq/ioredis).
RUN npm prune --omit=dev --no-audit --no-fund

# pandoc 3.14 : tarball officiel, sha256 épinglé (docs/decisions.md §1).
# Téléchargement via node (aucun curl/wget dans node:*-slim).
RUN node -e "fetch('https://github.com/jgm/pandoc/releases/download/3.14/pandoc-3.14-linux-amd64.tar.gz').then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status); const b = Buffer.from(await r.arrayBuffer()); require('node:fs').writeFileSync('/tmp/pandoc.tar.gz', b); })"

# Vérification du sha256 AVANT extraction (échec du build si divergence).
RUN node -e "const c = require('node:crypto'), f = require('node:fs'); const h = c.createHash('sha256').update(f.readFileSync('/tmp/pandoc.tar.gz')).digest('hex'); const want = 'c5f4720cdefb3f7bdc5d07202ef579feef0d1370773c873804dd8fdaa8c4f1b8'; if (h !== want) { console.error('pandoc sha256 mismatch : ' + h); process.exit(1); } console.log('pandoc tarball sha256 OK (' + h.slice(0, 16) + ')');"

RUN tar -xzf /tmp/pandoc.tar.gz -C /tmp pandoc-3.14/bin/pandoc

# ---------------------------------------------------------------------------
# Stage 2 — image de production (TeX Live 2026 + pandoc + worker)
# ---------------------------------------------------------------------------
# Épinglage par digest : index multi-arch (amd64 vérifié le 2026-12-14,
# manifeste amd64 sha256:eb82a407cb4a8bb92ac4fcb3b60fd965f2f35f81bb26f6a2a0d0b866fe5685dc,
# XeTeX 3.141592653-2.6 « TeX Live 2026 », base Debian forky/sid glibc 2.43).
FROM docker.io/texlive/texlive@sha256:4817e449593b3a0ae547200910a337721633926d5dbcd3116ec718e3be1f988d

# Runtime Node 26 : binaire uniquement compatible glibc (base glibc 2.43 >=
# bookworm 2.36). npm n'est pas nécessaire à l'exécution.
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /tmp/pandoc-3.14/bin/pandoc /usr/local/bin/pandoc

# Sanity check : node et pandoc doivent fonctionner sur cette base.
RUN node --version && pandoc --version | head -1

# Utilisateur non-root dédié (contracts/architecture.md §6 : uid 10001).
# /var/cache/fontconfig = cache police système (Debian : <cachedir> de
# /etc/fonts/fonts.conf) : rendu writable + volume persistant en compose.
RUN useradd --uid 10001 --create-home --home-dir /workspace --shell /usr/sbin/nologin notebook \
    && mkdir -p /var/cache/fontconfig /uploads /results \
    && chown -R notebook:notebook /var/cache/fontconfig /uploads /results

# Application worker : TS compilé + dépendances de production + filtres Lua
# + styles + fragment texmf + fixtures (utilisés par le smoke de bout en bout).
WORKDIR /app/worker
COPY --from=build --chown=notebook:notebook /repo/worker/dist         ./dist
COPY --from=build --chown=notebook:notebook /repo/worker/filters      ./filters
COPY --from=build --chown=notebook:notebook /repo/worker/style        ./style
COPY --from=build --chown=notebook:notebook /repo/worker/texmf        ./texmf
COPY --from=build --chown=notebook:notebook /repo/worker/fixtures     ./fixtures
COPY --from=build --chown=notebook:notebook /repo/worker/package.json ./package.json
COPY --from=build --chown=notebook:notebook /repo/node_modules        ./node_modules
COPY infra/worker-entry.mjs /app/entry.mjs

# Configuration de production (lues par worker/src/env.ts ; contrat
# render-job.md §9). Aucun secret : ce sont des chemins et des limites.
# - LATEX_ENGINE=binary : xelatex est dans l'image (PATH), pas de podman.
# - openin_any=p / openout_any=p : posés par render.ts à chaque tâche
#   (variables OPENIN_ANY/OPENOUT_ANY + TEXMFCNF fusionné le cas échéant) ;
#   le fragment worker/texmf/texmf.cnf est conservé dans l'image.
# - XDG_CACHE_HOME=/var/cache → cache fontconfig dans /var/cache/fontconfig
#   (volume persistant en compose ; cf. worker/REPORT-phase1.md §3.7).
ENV NODE_ENV=production \
    HOME=/workspace \
    TMPDIR=/workspace \
    XDG_CACHE_HOME=/var/cache \
    UPLOADS_DIR=/uploads \
    RESULTS_DIR=/results \
    TMP_DIR=/workspace \
    STYLE_DIR=/app/worker/style \
    FILTERS_DIR=/app/worker/filters \
    TEXMF_WORKER_CNF=/app/worker/texmf/texmf.cnf \
    PANDOC_BIN=/usr/local/bin/pandoc \
    LATEX_ENGINE=binary

USER notebook

# Healthcheck simple (brief INFRA) : la chaîne d'outils répond.
# NB : buildah/buildx n'embarquent pas HEALTHCHECK dans la config de l'image
# (vérifié 2026-12-15) ; docker-compose.yml redéclare le même test au niveau
# service, appliqué par podman compose.
# Une fois l'entrée BullMQ livrée (worker/src/index.ts), la sonde devra
# plutôt vérifier la connexion Redis (dette consignée, REPORT-phase2.md).
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD ["/usr/local/bin/node", "-e", "const { execFileSync } = require('node:child_process'); execFileSync('/usr/local/bin/pandoc', ['--version']); execFileSync('xelatex', ['--version']); process.exit(0);"]

# Entrée : importe dist/src/index.js si l'entrée BullMQ existe, sinon veille
# (infra/worker-entry.mjs — docker compose up doit rester possible).
CMD ["node", "/app/entry.mjs"]