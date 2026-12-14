# web/ — FRONT

**Agent responsable : FRONT.** Ossature Phase 0 ; code en **Phase 2** (parallèle à
BACKEND et INFRA), sur la base des contrats.

Périmètre : éditeur CodeMirror 6 + Yjs (curseurs visibles), collaboration temps réel,
aperçus « rapide » (HTML) et « fidèle » (PDF.js), écrans de compte et de partage, page
invité `/s/<token>`.

Contrats à respecter (figures) :
- [`../contracts/openapi.yaml`](../contracts/openapi.yaml) — appels API.
- [`../contracts/websocket-protocol.md`](../contracts/websocket-protocol.md) — provider
  et awareness (charge `AwarenessUser`, lecture seule).
- [`../contracts/render-job.md`](../contracts/render-job.md) — débounce/aperçus.

Critères d'acceptation : deux navigateurs convergent, y compris après une coupure réseau.

Rien d'exécutable pour l'instant.