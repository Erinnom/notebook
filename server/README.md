# server/ — BACKEND

**Agent responsable : BACKEND.** Ossature Phase 0 ; code en **Phase 2** (parallèle à
FRONT et INFRA), sur la base des contrats.

Périmètre : API Fastify (`/api/*`), comptes/sessions (Argon2id, cookies, CSRF),
documents, droits, partages, Hocuspocus (collab + persistance `yjs_state`), producteur
BullMQ, lecteur de résultats.

Contrats à respecter (figures) :
- [`../contracts/openapi.yaml`](../contracts/openapi.yaml) — API.
- [`../contracts/data-model.md`](../contracts/data-model.md) — DDL et règles.
- [`../contracts/websocket-protocol.md`](../contracts/websocket-protocol.md) — `/collab`.
- [`../contracts/render-job.md`](../contracts/render-job.md) — production des tâches.

Critères d'acceptation : tests des droits — propriétaire, invité lecture, invité
écriture, lien expiré ou révoqué.

Rien d'exécutable pour l'instant.