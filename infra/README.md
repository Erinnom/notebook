# infra/ — INFRA

**Agent responsable : INFRA.** Ossature Phase 0 ; finalisation en **Phase 2**.

Périmètre : Dockerfiles (`server.Dockerfile`, `worker.Dockerfile`), réseaux et secrets,
sauvegardes, CI. Le `docker-compose.yml` et le `Caddyfile` (racine et ici) sont déjà
amorces en ossature.

Livrables attendus :
- `server.Dockerfile` : multi-stage (build `web/` → build `server/` → `node:26-bookworm-slim`,
  runtime non-root, sert la SPA + l'API + Hocuspocus).
- `worker.Dockerfile` : base `texlive/texlive` (TL 2026) + pandoc 3.14 (SHA-256 épinglé)
  + filtres Lua + `notebook.sty` + `preview.css` + `texmf.cnf` (`openin_any=p`,
  `openout_any=p`) ; non-root, `read_only`, sans réseau sortant.
- Épinglage des images par **digest** ; `backup.sh` ; `ci/pipeline.yml`.

Critères d'acceptation : `docker compose up` démarre tout depuis un dépôt vierge.

Voir [`../docs/decisions.md`](../docs/decisions.md) pour les versions épinglées.