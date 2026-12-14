# Contrats d'interface — Phase 0

Ces fichiers sont **figures** : les sous-agents (RENDU, BACKEND, FRONT, INFRA,
SECURITE) construisent d'après eux et **ne les modifient pas**. Un sous-agent qui
constate un problème de contrat **demande** ; l'orchestrateur arbitre et informe les
autres. Toute modification passe par l'orchestrateur (commit dédié, dated).

| Fichier | Contenu | Consumé par |
|---------|---------|-------------|
| [`architecture.md`](architecture.md) | Vue d'ensemble, services, flux de données, isolation du worker, ADR condensés, risques | Tous |
| [`data-model.md`](data-model.md) | DDL PostgreSQL, règles (sessions, Yjs, partages, assets, rendus), bornes anti-abus | BACKEND, SECURITE |
| [`openapi.yaml`](openapi.yaml) | API REST (OpenAPI 3.1) : auth, documents, assets, partages, rendu, invité | BACKEND, FRONT, SECURITE |
| [`websocket-protocol.md`](websocket-protocol.md) | Protocole `/collab` : transport, messages, auth/autorisation, lecture seule, révocation, persistance | BACKEND, FRONT |
| [`render-job.md`](render-job.md) | Payload/résultat des tâches de rendu, pipeline, drapeaux de sécurité, filtres Lua, mesures | RENDU, BACKEND, SECURITE |

Décisions et versions épinglées : [`../docs/decisions.md`](../docs/decisions.md).
Arborescence cible : [`../docs/arborescence.md`](../docs/arborescence.md).

## Cycle de modification d'un contrat

1. Le sous-agent ouvre une demande (description du problème + proposition).
2. L'orchestrateur arbitre, met à jour le contrat, incrémente la note de version en
   tête du fichier modifié, et notifie les agents concernés.
3. Commit : `contrat(<fichier>): <raison>` — petit et explicite.