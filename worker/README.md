# worker/ — RENDU

**Agent responsable : RENDU.** Ossature Phase 0 (structure + contrats) ; le code est
livré en **Phase 1** (prototype CLI + mesures), puis industrialisé.

Périmètre : pipeline pandoc → filtres Lua → (HTML | XeLaTeX), `.sty` par défaut, CSS
d'aperçu, worker BullMQ, CLI de mesure.

Contrats à respecter (figures) :
- [`../contracts/render-job.md`](../contracts/render-job.md) — payload/résultat, drapeaux
  de sécurité, filtres, mesures.
- [`../contracts/architecture.md`](../contracts/architecture.md) §2.2, §6 — isolation.

Critères d'acceptation : un document de référence sort en **HTML et PDF avec les mêmes
blocs (info/warning/danger/tip) et tableaux** ; temps mesurés et comparés aux cibles
(aperçu < 300 ms, PDF < 5 s / 10 pages).

Rien d'exécutable pour l'instant — voir `docs/decisions.md` pour les versions épinglées.