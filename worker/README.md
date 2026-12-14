# worker/ — RENDU

**Agent responsable : RENDU.** **Phase 1 livrée** : pipeline de rendu complet
(CLI + bibliothèque), filtres Lua, styles, fixtures et tests — voir
[`REPORT-phase1.md`](REPORT-phase1.md) pour les mesures vs cibles et l'arbitrage D6.

Périmètre : pipeline pandoc → filtres Lua → (HTML | XeLaTeX), `.sty` par défaut, CSS
d'aperçu, worker BullMQ (Phase 2), CLI de mesure.

Contrats à respecter (figures) :
- [`../contracts/render-job.md`](../contracts/render-job.md) — payload/résultat, drapeaux
  de sécurité, filtres, mesures.
- [`../contracts/architecture.md`](../contracts/architecture.md) §2.2, §6 — isolation.

## Utiliser le CLI (Phase 1)

```sh
# depuis la racine du dépôt (npm install une seule fois)
npx tsx worker/src/cli.ts worker/fixtures/reference.md --format html --runs 5
npx tsx worker/src/cli.ts worker/fixtures/benchmark-10p.md --format pdf
```

Le CLI rejoue exactement le pipeline de la tâche BullMQ (`renderJob`) et imprime un
tableau de mesures comparé aux cibles du contrat (§7 : HTML < 300 ms, PDF < 5 s/10p).

## Tests

```sh
npm test --workspace @notebook/worker
```

26 tests : rendu HTML/PDF de la fixture de référence (admonitions, tableaux, asset,
injections hostiles neutralisées), validation `RenderResult`, garde-fous (tailles,
timeout), et asserts de temps (cibles + régression du piège d'alias pandoc).

## Moteur LaTeX

`detectEngine` choisit : binaire `xelatex` sur le PATH (cas de production, dans le
conteneur worker), sinon conteneur podman `texlive/texlive` (cas de dev sur hôte sans
TeX). Le code de production est le même dans les deux cas.

Critères d'acceptation (rappel) : un document de référence sort en **HTML et PDF avec
les mêmes blocs (info/warning/danger/tip) et tableaux** ; temps mesurés et comparés aux
cibles. — **Atteints** (cf. rapport).