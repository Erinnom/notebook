# infra/ — INFRA (Phase 2, livré)

**Agent responsable : INFRA.** Périmètre : Dockerfiles, compose, Caddyfile,
sauvegardes, CI.

## Livrables

| Fichier | Rôle |
| --- | --- |
| `server.Dockerfile` | Multi-stage : build web (SPA) → build server (tsc) → runtime `node:26-bookworm-slim` non-root (uid 10001), sert SPA + API + Hocuspocus, healthcheck `/api/health`. |
| `worker.Dockerfile` | Base `texlive/texlive` TL2026 épinglée par digest + pandoc 3.14 (sha256 vérifié au build) + worker compilé ; non-root uid 10001 ; `LATEX_ENGINE=binary`. |
| `worker-entry.mjs` | Entrée du conteneur : importe l'entrée BullMQ (`dist/src/index.js`) dès qu'elle existe. |
| `../docker-compose.yml` | Topologie complète : 3 réseaux (frontend, backend, render **interne sans sortie**), images épinglées par digest, volumes nommés, durcissement worker (`read_only`, tmpfs, `cap_drop ALL`, `no-new-privileges`, limites 2 CPU / 2 Go / 256 pids). |
| `Caddyfile` | TLS : sentinel `internal` (auto-signé, défaut) ou email ACME renseigné (Let's Encrypt). CSP alignée front (worker-src blob: pour pdfjs), `flush_interval -1`, proxy vers `server:3000`. |
| `backup.sh` | `pg_dump -Fc` + tar des volumes uploads/render-results via conteneur one-shot épinglé, rotation `BACKUP_KEEP`. |
| `ci/pipeline.yml` | GitHub Actions : typecheck/tests (Postgres+Redis services) → build images → smoke compose + rendu E2E HTML/PDF réel. |

## Démarrage (exigence produit : une commande)

```bash
cp .env.example .env        # facultatif : tous les défauts fonctionnent en local
docker compose up --build --wait
# → http://localhost (certificat auto-signé)
```

Runtime podman rootless (hôte sans démon Docker) :

```bash
export DOCKER_HOST=unix:///run/user/1000/podman/podman.sock
docker compose up --build --wait
```

Notes rootless (vérifiées, voir REPORT-phase2.md) :
- les conteneurs tournent en uid 10001 : les **volumes nommés** du compose
  fonctionnent ; un bind mount hôte serait lu/écrit en uid décalé (utiliser
  `:U` le cas échéant) ;
- le tmpfs `/workspace` porte `mode=1777` (podman rejette `uid=`/`gid=`) ;
- ports < 1024 non publiables sans `ip_unprivileged_port_start` : définir
  `HTTP_PORT=8080` et `HTTPS_PORT=8443` dans `.env` (puis
  `PUBLIC_URL=http://localhost:8080`) ;
- postgres 18+ monte son volume sur `/var/lib/postgresql` (déjà corrigé) ;
- les healthchecks sont déclarés au niveau compose (buildah/buildx
  n'embarquent pas HEALTHCHECK d'image).

## Épinglages (index multi-arch, vérifiés 2026-12-14/15)

| Image | Digest | Version |
| --- | --- | --- |
| `texlive/texlive` | `sha256:4817e449…b988d` | TL2026 (XeTeX 2.6) |
| `node:26-bookworm-slim` | `sha256:4a580776…9ba2f` | v26.15.0 |
| `postgres:18-alpine` | `sha256:160c9d77…bf58` | 18.7 |
| `redis:8-alpine` | `sha256:784c64a8…8c1d` | 8.12.2 |
| `caddy:2.11.9-alpine` | `sha256:003a9780…836f0` | 2.11.9 |

Pandoc 3.14 : tarball GitHub, sha256 `c5f4720c…4f1b8` vérifié au build.

## Sauvegardes

```bash
BACKUP_DIR=./backups BACKUP_KEEP=7 infra/backup.sh
```

Démarrer la stack avant (pg_dump passe par le conteneur `db`).

Voir [`../docs/decisions.md`](../docs/decisions.md) et
[`REPORT-phase2.md`](REPORT-phase2.md) pour le détail.