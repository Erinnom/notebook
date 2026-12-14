# Rapport Phase 1 — RENDU (prototype CLI + mesures)

Date : 2026-12-14. Auteur : sous-agent RENDU (developer), finalisé et arbitré par
l'intégration. Périmètre : `contracts/render-job.md` (contrat), cibles §7.

## Verdict

| Cible (contrat §7) | Mesure | Verdict |
|---|---|---|
| Aperçu HTML < 300 ms (reference.md, médiane 5 runs) | **52 ms** (pandoc 51 ms) | ✓ |
| Aperçu HTML < 300 ms (benchmark 10 pages, médiane 5 runs) | **101 ms** (pandoc 99 ms) — *463 ms avant correctif `codealias.lua`* | ✓ |
| PDF < 5 s pour 10 pages (benchmark, médiane 3 runs) | **2,66 s** (latex 2,57 s), exactement 10 pages | ✓ |
| PDF < 5 s — reference.md (2 pages) | 2,92 s | ✓ (sans cible formelle) |

Tests : **26/26 verts** (`npm test --workspace @notebook/worker`), dont une régression
spécifique au piège d'alias pandoc (décrite ci-dessous).

**Arbitrage D6 : rendu 100 % worker confirmé** — le repli « HTML en direct dans le
process server » n'est pas nécessaire (voir §4).

## 1. Environnement de mesure

- Hôte Omarchy/Arch, 20 CPU ; Node 26.15.0 (mise), npm 11.21.3, pandoc **3.14**
  (`~/.local/bin`), TypeScript 5.9.3, vitest 5.1.2.
- XeLaTeX : **TeX Live 2026** via conteneur `docker.io/texlive/texlive:latest`
  (digest repo `sha256:4817e449…`, id `498b613a70ad`) sous **podman rootless**
  (`--network=none` pour la compilation). Aucun paquet TeX sur l'hôte.
- Méthode : CLI `--runs N`, médiane rapportée ; première run à froid (cache
  fontconfig) exclue de la médiane mais rapportée. Volume fontconfig persistant
  monté sur `/var/cache/fontconfig` (voir §3.7).

## 2. Ce qui est livré

Conforme à `docs/arborescence.md` (à l'exception de `src/index.ts`, worker BullMQ,
qui est Phase 2) :

- `src/render.ts` — pipeline unique partagé CLI ↔ future tâche BullMQ : préparation
  `TMP_DIR/<jobId>`, réécriture des références, pandoc (drapeaux §5 exacts), XeLaTeX
  jusqu'à 3 passes avec détection de relance, validation de sortie (`%PDF`,
  `maxOutputBytes`, `pageCount`), nettoyage toujours, `RenderResult` horodaté.
- `src/cli.ts` — CLI de mesure (`--format html|pdf`, `--runs N`, tableau comparé aux
  cibles), `src/env.ts`, `src/types.ts` (miroir strict du contrat + validateur).
- Engine LaTeX abstrait (`LatexEngine`) : **binaire** (production, xelatex dans le
  PATH du conteneur worker) ou **podman** (dev). Le code de production est rejoué
  tel quel ; seule la détection change.
- Filtres Lua : `table.lua`, `admonition.lua`, `assets.lua`, `safety.lua`
  (+ `codealias.lua`, 5e filtre ajouté en cours de phase — voir §3.2).
- Styles : `notebook.sty` (fontspec, `\notebox` tcolorbox ×4, tableaux, titres),
  `preview.css` (imité en HTML), `header-notebook.tex`, `texmf/texmf.cnf`
  (`openin_any=p`, `openout_any=p`).
- Fixtures : `reference.md` (admonitions, tableaux, maths, asset `asset:<id>`,
  blocs de code, injections hostiles : HTML brut, `\write18`, URL d'image externe)
  + `benchmark-10p.md` (10 pages exactement, dont blocs ```` ```js ````).
- Tests : rendu HTML/PDF de la référence, neutralisations prouvées, garde-fous
  (limites, timeout hard-kill), asserts de temps.

## 3. Divergences au contrat et découvertes empiriques

1. **Regex `pageCount`** (contrat §4.5) : XeTeX TL2026 écrit
   `Output written on X (N pages).` — sans nombre d'octets ni virgule. Le motif
   original `\((\d+) pages?,` ne matchait jamais ; corrigé en `\((\d+) pages?\b`.
   `pdfinfo` reste disponible en recoupement (tests).
2. **Piège d'alias pandoc — nouveau filtre `codealias.lua`** : pandoc 3.14 paie
   **~400 ms constants par processus** quand un bloc de code porte un alias court
   (`js`, `py`, `rb`, `sh`, `ts`, `yml`, `jsx`) ; le nom canonique
   (`javascript`, `python`, …) coûte < 20 ms. Coût côté *writer* (HTML et LaTeX ;
   `-t json`/`-t plain` non affectés), indépendant de la taille du document.
   C'est ce qui portait le benchmark 10 pages à 463 ms (cible 300 ms manquée).
   Correctif : filtre Lua normalisant alias → canonique (map vérifiée contre
   `pandoc --list-highlight-languages`), coloration syntaxique préservée
   (vs `--syntax-highlighting=none`, qui coûte 5 ms mais décolore).
   Benchmark 10 pages : **463 ms → 101 ms**. Contrat §6 mis à jour (5e filtre,
   ordre `table, admonition, assets, codealias, safety`).
3. **`--embed-resources` inopérant sous `--sandbox`** (pandoc 3.14 : « Could not
   fetch resource ») : l'inlining des images `data:` est fait côté TS
   (`inlineHtmlAssets`), ce qui est plus sûr de toute façon (pas de fetch réseau).
4. **`-H` n'accepte pas la syntaxe `=`** : argument séparé dans les args pandoc.
5. **kpathsea ne fusionne pas plusieurs `texmf.cnf`** (seul le premier de
   `TEXMFCNF` est lu) : le engine podman écrit par tâche un `TEXMFCNF` fusionné =
   `texmf.cnf` de l'image + fragment worker (`openin_any=p`/`openout_any=p`).
   Vérifié : `openin_any=p` ne bloque pas les recherches kpathsea hors cwd — le
   `STYLE_DIR` monté séparément fonctionne.
6. **`-interaction-mode=` n'existe pas dans xetex TL2026** : utiliser
   `-interaction=nonstopmode`.
7. **Cache fontconfig froid** : la première passe xelatex d'un conteneur froid
   reconstruit le cache (~3,6–4,1 s). Avec un volume persistant
   `/var/cache/fontconfig` : 4,1 s → 0,5 s. **Conséquence INFRA Phase 2** : le
   compose worker doit monter un volume de cache fontconfig (ou préchauffer au
   build) — sinon la première compilation de chaque déploiement paie ~4 s.
8. Toutes les passes XeLaTeX tiennent dans **un seul `podman run`** (démarrage
   unique par tâche) ; `--network=none` sur la compilation.

## 4. Arbitrage D6

La décision D6 prévoyait un repli « server exécute pandoc-HTML en direct » **si le
HTML dépasse 300 ms**. Mesures après correctif §3.2 :

- document typique (reference.md) : 52 ms ;
- document 10 pages dense : 101 ms ;
- la cible est tenue **avec ~3× de marge** sur le pire cas mesuré, et la marge
  restante couvre l'aller-retour file+volume (la cible du contrat est explicitement
  « hors file »).

**Conclusion : on conserve le rendu 100 % worker** (isolation uniforme HTML/PDF,
un seul code path, même payload — le contrat ne bouge pas). Le repli in-process
reste documenté comme option si la Phase 3 (intégration E2E) révèle que
l'orchestration BullMQ ajoute > 150 ms de bout en bout sur un document typique.

## 5. Dettes et chantiers Phase 2 (worker)

- `src/index.ts` : entrée BullMQ (file `render`, `attempts: 1`,
  `WORKER_CONCURRENCY`), branchement sur `renderJob` — le pipeline est prêt.
- Dockerfile worker (INFRA) : `texlive/texlive:latest` épinglé par digest +
  installation pandoc 3.14 + copie `filters/`, `style/`, `texmf/` ; utilisateur
  non-root ; volume fontconfig persistant (§3.7).
- Mesure de bout en bout de l'orchestration (enqueue → résultat) en Phase 3.
- `preview.css`/`notebook.sty` : validations esthétiques fines possibles en Phase 3.

## 6. Reproduction des mesures

```sh
cd worker
npx tsx src/cli.ts fixtures/reference.md     --format html --runs 5
npx tsx src/cli.ts fixtures/benchmark-10p.md --format html --runs 5
npx tsx src/cli.ts fixtures/benchmark-10p.md --format pdf  --runs 3
npm test --workspace @notebook/worker   # depuis la racine ; 26 tests
```

Prérequis : `pandoc` ≥ 3.14 sur le PATH (ou `~/.local/bin`), podman rootless +
image `texlive/texlive:latest` pour le format PDF sur hôte sans TeX.