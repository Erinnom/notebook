# Format des tâches de rendu — contrat BACKEND ↔ RENDU

Statut : **Phase 0 — contrat, en attente de validation.**

Ce contrat est la frontière entre le **producteur** (server, qui enrolle) et le
**consommateur** (worker, qui exécute). Il est volontairement *transport-agnostique* :
le même payload sert à une tâche BullMQ aujourd'hui, ou à un appel pandoc en direct
dans le process server (repli de la décision D6) sans changer rien d'autre.

## 1. Flux

```
client ──markdown──▶ server ──enqueue RenderJob──▶ Redis (file "render")
                                                        │
                                                 worker (isolé)
                                                        │ lit uploads/ (ro)
                                                        │ pandoc + filtres Lua + xelatex
                                                        │ écrit render-results/<jobId>
                                                        ▼
client ◀──statut/résultat── server ◀──returnvalue BullMQ──┘
        (server persiste render_jobs via événements completed/failed)
```

Le worker **n'écrit jamais en base** et **ne connaît aucun secret** : il reçoit tout
dans le payload, lit les assets sur un montage lecture seule, écrit le résultat sur un
montage unique, et renvoie ses métriques dans la valeur de retour de la tâche.

## 2. Payload de la tâche (`RenderJob`)

JSON (sérialisé par BullMQ). Champs marqués ◈ sont obligatoires.

```jsonc
{
  "jobId": "9f2c…",                 // ◈ uuid, == render_jobs.id (corrélation)
  "documentId": "b1a4…",            // ◈ uuid
  "format": "pdf",                  // ◈ "pdf" | "html"
  "priority": 2,                    //    1 = aperçu HTML (haute), 2 = PDF fidèle
  "markdown": "# Titre\n…",        // ◈ source courante (≤ 2 MiB) — réécrite par le server : les
                                    //    images distantes y sont remplacées par asset:<id> (§8)
  "sourceHash": "sha256…",          // ◈ hex, SHA-256 du `markdown` fourni par le CLIENT (avant
                                    //    réécriture ; dédup anti-double-rendu, §2 règles)
  "assets": [                       //    manifeste des images référencées (peut être vide)
    { "id": "c3d…", "relPath": "b1a4…/c3d….png", "mime": "image/png", "byteSize": 20480 }
  ],
  "requestedBy": { "kind": "user", "id": "…" } | { "kind": "guest", "shareId": "…" } | null,
  "limits": {                       //    borne l'exécution (voir §5)
    "timeoutMs": 120000,
    "maxInputBytes": 2097152,
    "maxPages": 400,
    "maxOutputBytes": 67108864
  },
  "createdAt": "2026-12-14T12:00:00Z"
}
```

Règles :
- `assets[].relPath` est relatif à la racine `UPLOADS_DIR` ; le worker y accède en
  **lecture seule**. Toute référence `asset:<id>` du markdown dont l'`id` est absent du
  manifeste est remplacée par un signalement « image manquante » (jamais une URL libre).
- `markdown` du payload ≠ markdown stocké : le server réécrit le markdown DU JOB à
  l'enqueue (images distantes → `asset:<id>`, §8) ; le document stocké et le client
  conservent leurs URLs d'origine. `sourceHash` reste le hash du markdown client
  (c'est lui qui alimente la dédup `findActiveDuplicate`).
- `priority` : BullMQ traite les priorités basses d'abord → HTML (1) passe devant PDF (2).

## 3. Valeur de retour (`RenderResult`)

Retournée par le worker comme `returnvalue` de la tâche BullMQ ; le server la persiste
dans `render_jobs` (via les événements `completed`/`failed` de la file).

```jsonc
{
  "jobId": "9f2c…",                 // ◈
  "status": "done",                 // ◈ "done" | "failed"
  "resultPath": "9f2c….pdf",        //    nom du fichier dans RESULTS_DIR (null si failed)
  "outputBytes": 133120,            //    taille du résultat
  "pageCount": 10,                  //    PDF uniquement (null sinon)
  "timingsMs": {                    // ◈ mesures (voir §7)
    "prepare": 4,                   //    mise en place du répertoire + copie des assets
    "pandoc": 180,                  //    pandoc (→ latex ou → html)
    "latex": 3100,                  //    xelatex (PDF uniquement, 0 sinon)
    "total": 3290
  },
  "error": null,                    //    message court (≤ 500 o) si failed, tronqué/sanitisé
  "errorKind": null                 //    "timeout" | "pandoc" | "latex" | "limits" | "internal"
}
```

- `resultPath` est un **nom de fichier nu** (pas de chemin absolu, pas de `..`) : le
  server le joint à `RESULTS_DIR` lui-même. Le worker ne renvoie jamais de chemin
  absolu (évite toute fuite de structure de répertoires).
- En cas d'échec, `status:"failed"`, `resultPath:null`, `error` + `errorKind` renseignés.

## 4. Pipeline d'exécution (worker)

Étapes, dans l'ordre, pour un `RenderJob` :

1. **Préparation** : créer `TMP_DIR/<jobId>/` (unique par tâche) ; y écrire
   `input.md` (le `markdown`) ; copier/locker chaque `asset` depuis `UPLOADS_DIR/<relPath>`
   vers `TMP_DIR/<jobId>/assets/` ; vérifier `byteSize` et l'empreinte (optionnel).
2. **Réécriture des références** : remplacer `asset:<id>` par le chemin relatif de
   l'asset copié (ou le laisser au filtre Lua — voir §6). Les URLs `http(s):`, `data:`
   et chemins absolus présents dans le markdown sont **neutralisés** (filtre sécurité).
   En temps normal les URLs distantes ont déjà été remplacées par `asset:<id>` par le
   server à l'enqueue (§8) ; ce filtre ne rattrape que les survivantes (échec de
   téléchargement, budget d'images dépassé).
3. **Pandoc** : exécuter pandoc avec les drapeaux du §5 et les filtres du §6.
   - `format:"html"` → sortie `render-results/<jobId>.html` (HTML autonome, images
     inlinées en `data:` URI, CSS d'aperçu inclus).
   - `format:"pdf"` → produit un fichier `.tex` intermédiaire, puis XeLaTeX.
4. **XeLaTeX** (PDF uniquement) : compiler le `.tex` produit par pandoc avec
   `--pdf-engine=xelatex`, en mode restreint (§5). Relance jusqu'à stabilisation des
   références (max 3 passes, sinon échec `latex`).
5. **Post-traitement** : valider la sortie (signature `%PDF` pour un PDF ; taille ≤
   `maxOutputBytes` ; `pageCount` lu via un utilitaire léger, ex. `\pdfinfo`/`pdfinfo`
   ou comptage `/Type /Page`). Déplacer vers `RESULTS_DIR/<jobId>.<ext>`.
6. **Nettoyage** : supprimer `TMP_DIR/<jobId>/` (toujours, même en cas d'erreur).
7. **Retour** : renvoyer le `RenderResult` (§3).

## 5. Drapeaux de sécurité (non négociables)

### Pandoc

```
pandoc --sandbox \
  --from=markdown-raw_tex-raw_attribute \
  --lua-filter=<filters>/table.lua \
  --lua-filter=<filters>/admonition.lua \
  --lua-filter=<filters>/callouts.lua \
  --lua-filter=<filters>/assets.lua \
  --lua-filter=<filters>/metadata.lua \
  --lua-filter=<filters>/codealias.lua \
  --lua-filter=<themes>/<slug>/filters/*.lua \    # filtres du thème (0..n, triés)
  --lua-filter=<filters>/safety.lua \
  --template=<themes>/<slug>/template.latex \    # squelette PDF du thème
  --highlight-style=tango \              # jeu de couleurs documenté par le template
  --pdf-engine=xelatex \
  --pdf-engine-opt=-no-shell-escape \
  --resource-path=<jobDir>:<themeDir>:<styleDir> \
  -o <output>
```

- `--sandbox` : borne l'accès fichier/réseau de pandoc (défense en profondeur, cf.
  CVE-2025-51591). Ne remplace pas l'isolation du conteneur.
- `-raw_tex-raw_attribute` : retire le TeX brut et les attributs bruts de la chaîne de
  lecture. Les formules (`$…$`, `$$…$$`, `\(…)`, `\[…]`) restent des nœuds `Math`
  (extensions `tex_math_*`, préservées).
- `--pdf-engine-opt=-no-shell-escape` : interdit `\write18` (commands shell depuis LaTeX).
- `--resource-path` : pandoc ne résout les `\includegraphics`/`\usepackage` que dans le
  répertoire de tâche, le dossier du thème et le dossier de style (références partagées).
- Registre de thèmes : la clé frontmatter `theme:` (regex simple, §6) sélectionne le
  dossier `<styleDir>/themes/<slug>/` ; l'allowlist **est** la liste des dossiers sous
  `themes/` ; clé absente ou inconnue → thème `default`. Le dossier du thème porte
  `template.latex` + `template-style.sty` (noms conservés) et peut porter des
  `filters/*.lua` supplémentaires.

### XeLaTeX (via texmf.cnf du worker + options)

- `openin_any = p` et `openout_any = p` (dans le `texmf.cnf` embarqué) : TeX ne lit/
  n'écrit que dans l'arborescence du programme (répertoire de tâche). Couvre la
  lecture de fichiers via `\input`/`\openin` même si le filtre Lua était contourné.
- `-no-shell-escape` (déjà via pandoc) + `HOME` et `TMPDIR` pointés vers `TMP_DIR/<jobId>`.
- `TEXINPUTS` inclut `<themeDir>` (dossier du thème sélectionné : `template-style.sty`)
  et le répertoire de tâche.
- Interaction nulle : `-interaction-mode=nonstopmode` (jamais d'attente clavier).

### Isolation conteneur (rappel INFRA, voir architecture §6)

Non-root, `read_only`, tmpfs par tâche, `cap_drop:[ALL]`, `no-new-privileges`, réseau
interne sans sortie, `cpus:2`, `mem_limit:2g`, `pids_limit:256`, deadline de tâche =
`limits.timeoutMs` (hard-kill au-delà).

## 6. Filtres Lua (responsabilités — implémentation = RENDU)

Tous les filtres sont embarqués dans l'image worker (les utilisateurs n'en envoient pas).

| Fichier | Rôle |
|---------|------|
| `table.lua` | Restructure les `Table` : largeurs de colonnes bornées, en-têtes stylés, caption ; rend les tableaux lisibles en HTML **et** en LaTeX de façon cohérente. |
| `admonition.lua` | Transforme les `Div` aux classes `info`, `warning`, `danger`, `tip` (syntaxe `::: {.info} … :::`) en boîtes stylées : `<div class="admonition info">` en HTML, environnement tcolorbox du template (`\begin{calloutnote}{Note}` etc.) en LaTeX, titre par défaut ou attribut `title="…"`. Alias de la syntaxe du template : `note` ≡ `info`, `important` ≡ `danger`. Toute autre classe de Div est conservée neutre. |
| `callouts.lua` | Filtre du template PDF (Erinnom/pdf-template, repris tel quel **sauf le handler `CodeBlock`**, ajouté 2026-12-22) : syntaxe native `::: note\|tip\|warning\|important` (inerte pour la syntaxe du contrat, déjà traitée par `admonition.lua`), blocs de code sans langage → encadré `codebox`, tableaux re-stylés (en-tête coloré, lignes alternées). **Légendes de code** : un bloc de code portant l'attribut pandoc `caption="…"` (syntaxe `{caption="…" .lang}`, attributs séparés par des espaces) reçoit la légende « Listing N. … » — en LaTeX, bandeau titré de l'environnement `codeboxtitled` (compteur `tplcode`, `template-style.sty` ; les blocs avec langage sont rendus par le writer pandoc puis réinjectés en raw, le wrapper `Shaded` étant remplacé par la version titrée) ; en HTML, `figure` native + `figcaption` (compteur CSS `nbcode`, `preview.css`). Conséquence de template : quand *tous* les blocs de code sont légendés, aucun `CodeBlock` ne subsiste à l'étape writer → `highlighting-macros` vide → les deux templates portent un repli tango figé (`$else$`, synchronisé sur le vidage de la variable). |
| `safety.lua` | (1) Neutralise le HTML brut : supprime/dégrade les `RawBlock`/`RawInline` de format `html`. (2) Filtre les commandes TeX dangereuses — deux groupes (D21) : **E/S + expansion** (`\input`, `\include`, `\includeonly`, `\openin`, `\openout`, `\write`, `\catcode`, `\csname`, `\endcsname`, `\expandafter`, `\scantokens`…) filtrés **dans les nœuds `Math` et les blocs bruts** ; **définitions de macros** (`\newcommand`, `\renewcommand`, `\def`, `\let`) filtrées **dans les nœuds `Math` seulement** — sous `--from=markdown-raw_tex-raw_attribute` le reader ne produit aucun bloc brut latex, donc les blocs bruts présents à l'étape `safety` sont tous émis par les filtres amont (mécanique des tableaux `{\def\LTcaptype{none}}`, `\renewcommand{\arraystretch}{1.45}`) ou reproduisent du code utilisateur en verbatim ; les filtrer cassait le rendu (groupes nus typesetés : « 1.31.45 tablenone » au-dessus des tableaux). Commandes supprimées, arguments entre accolades conservés inertes (défense en profondeur ; l'isolation reste la protection principale). (3) Bloque les URLs d'images non `asset:` (remplace par un placeholder). |
| `assets.lua` | Résout `asset:<id>` → chemin local de l'asset copié (PDF : `\includegraphics` ; HTML : `data:` URI inline). Applique la borne de taille par image. |
| `metadata.lua` | Normalise le frontmatter YAML consommé par le template PDF. `accent` : convention `RRGGBB` **ou** `#RRGGBB`, réécrit en `RRGGBB` (pandoc échappe `#` en `\#`, ce qui casserait `\definecolor`) ; hex invalide → clé supprimée. `logo`/`logo-header` : si la valeur est l'**id ou le relPath d'un asset du manifeste**, l'asset est copié dans le répertoire de tâche (`assets/<fichier>`, résolu via `--resource-path`) ; sinon la valeur est laissée telle quelle. Booléens connus (`toc`, `numbersections`, `listings`, `multirow`, `strikeout`, `svg`, `titlepage`, `logo-header`) : booléen YAML ou chaîne « true »/« false » (toutes casses) → booléen (sans normalisation, la chaîne « false » serait *vraie* pour `$if(clé)$`) ; valeur invalide → clé supprimée. `date`/`\today` : le marqueur `\today` — clé `date` du frontmatter ou `\today` littéral dans le corps (simple `Str`, `raw_tex` désactivé) — devient la commande LaTeX brute `RawInline("latex", "\today")` en sortie LaTeX (résolution XeLaTeX à la compilation ; une chaîne metadata serait échappée en `\textbackslash today`, littéral dans le PDF) ; en sortie HTML (latex brut ignoré), la date du jour formatée `JJ/MM/AAAA`. `\todayfoo` (collé à une lettre, autre nom de commande) traverse intact. Sans `date` ni `\today`, le template utilise son propre `\today`. Toute autre clé traverse intacte. |
| `codealias.lua` | Normalise les aliases courts de langages (`js`, `py`, `rb`, `sh`, `ts`, `yml`, `jsx`) en noms canoniques : pandoc 3.14 paie ~400 ms constants par processus à la résolution de ces aliases (mesure Phase 1) ; la neutralisation conserve la coloration syntaxique. |

**Filtres de thème** (registre `worker/style/themes/<slug>/` ) : chaque thème peut
porter des `filters/*.lua` supplémentaires (0, 1 ou plusieurs, triés par nom). Ils sont
appliqués **après** les filtres globaux ci-dessus et **avant** `safety.lua`. Le thème
`default` n'en porte pas. La clé frontmatter `theme:` est parsée par regex simple
(premier bloc `---…---`, clé racine non indentée, valeur nue ou entre guillemets,
caractères `[A-Za-z0-9_-]`) ; allowlist = noms des dossiers sous `themes/` ; clé
absente ou hors allowlist → `default`. Le thème sélectionné détermine `--template`,
`--resource-path`, `TEXINPUTS` et les montages conteneur (dossier `<styleDir>/themes/<slug>/`
monté en lecture seule).

Ordre d'application : `table`, `admonition`, `callouts`, `assets`, `metadata`, `codealias`,
filtres du thème, puis `safety` en dernier (il nettoie ce qui subsiste). Le contrat impose
uniquement que `safety` tourne **après** les autres, et que `admonition` précède
`callouts` (la syntaxe du contrat est traitée en priorité ; les deux filtrent émettent
les mêmes environnements).

## 7. Mesures de temps (contrat de la Phase 1)

- Le worker chrono chaque étape (`prepare`, `pandoc`, `latex`, `total`) via `performance.now()`
  ou `Date.now()` et les renvoie dans `timingsMs`.
- **Cibles** : aperçu HTML < 300 ms (pandoc+filtres, hors file) ; PDF < 5 s pour 10 pages
  (pandoc+xelatex). La Phase 1 (CLI RENDU) mesure et compare **avant** la Phase 2.
- Le CLI de développement (`worker/src/cli.ts <fichier.md> --format html|pdf`) rejoue le
  même pipeline et imprime un tableau de mesures — c'est l'outil de la Phase 1.

## 8. Gestion des erreurs et des limites

| Cas | Comportement |
|-----|--------------|
| `markdown` > `maxInputBytes` | échec immédiat `errorKind:"limits"` |
| asset manquant/introuvable | placeholder « image manquante », le rendu continue |
| image > 5 MiB ou trop d'images | les excédentaires deviennent des placeholders |
| image distante (`https://…`) | résolue par le **server avant l'enqueue** (voir §8.1) ; toute URL restante après échec → placeholder « image bloquée » (`safety.lua`), le rendu continue |
| pandoc exit ≠ 0 | `errorKind:"pandoc"`, message tronqué (sans stacktrace complète) |
| xelatex exit ≠ 0 après 3 passes | `errorKind:"latex"`, on inclut les 40 dernières lignes de log (sanitisées) |
| dépassement `timeoutMs` | hard-kill du processus enfant, `errorKind:"timeout"` |
| sortie > `maxOutputBytes` | `errorKind:"limits"` |
| toute exception inattendue | `errorKind:"internal"`, message court |

- `error` est **sanitisé** : pas de chemin absolu, pas de contenu utilisateur brut
  tronqué à 500 octets, échappé (il sera rejoué tel quel dans l'UI et les logs).
- Pas de retry côté worker ; BullMQ `attempts: 1` (un contenu hostile ne doit pas être
  rejoué en boucle). Les retries éventuels sont décidés par le server (rare).

### 8.1 Images distantes (résolues par le server à l'enqueue — décision D15)

Le worker n'a **pas de réseau sortant** (§6 architecture) : les images référencées par
URL dans le markdown (`![…](https://…)` y compris `<…>` + titre, et `<img src="…">`)
sont téléchargées par le server (`server/src/render/remote-images.ts`) au moment de
l'enqueue, stockées comme des assets ordinaires
(`uploads/<document_id>/<asset_id>.<ext>` + ligne `assets`), puis le markdown DU JOB
est réécrit en `asset:<id>`. Le document stocké n'est jamais réécrit.

- **id d'asset déterministe** : préfixe 12 car. de `sha256("<documentId>:<url>")`
  (formaté en UUID — `assets.id` est une clé primaire globale, le hash est donc scopé
  par document) → un asset déjà présent pour le document est réutilisé sans
  re-téléchargement (l'aperçu frappe-frappe ne re-télécharge pas à chaque frappe).
- **SSRF borné** : après résolution DNS, les adresses privé/boucle/liens-local sont
  rejetées (127.0.0.0/8, 10/8, 172.16/12, 192.168/16, 169.254/16, ::1, fc00::/7,
  fe80::/10) ; re-vérifié à chaque saut de redirection. Risque résiduel de DNS
  rebinding (vérifier-puis-se-connecter) — cf. D15.
- **Bornes par image** : ≤ 5 MiO (aligné upload), timeout ~10 s par saut,
  ≤ 3 redirections, refus si content-type non image ou magic bytes non image
  (PNG/JPEG/GIF/WebP). **Bornes par job/document** : ≤ 50 URLs téléchargées par job
  (aligné `MAX_IMAGES_PER_DOC` du worker), ≤ 200 images par document (aligné upload).
- **Tolérance** : un échec de téléchargement ne fait jamais échouer le rendu —
  l'URL reste telle quelle dans le markdown du job → placeholder côté worker
  (`safety.lua`), log côté server.
- `http:` n'est accepté qu'en configuration (`REMOTE_IMAGE_ALLOW_HTTP`, défaut false ;
  trappe de test — le serveur node:http des tests est joint en http sur une adresse
  privée, `REMOTE_IMAGE_ALLOW_PRIVATE` dans le même cas).

## 9. Variables d'environnement du worker (config, pas secrets)

| Variable | Exemple | Rôle |
|----------|---------|------|
| `REDIS_URL` | `redis://redis:6379` | file (réseau interne) |
| `UPLOADS_DIR` | `/uploads` (ro) | lecture des assets |
| `RESULTS_DIR` | `/results` (rw) | écriture des rendus |
| `TMP_DIR` | `/workspace` (tmpfs) | répertoires par tâche |
| `STYLE_DIR` | `/style` (ro, image) | registre de thèmes `themes/<slug>/` (`template.latex`, `template-style.sty`, `filters/*.lua`), `preview.css` (HTML) |
| `WORKER_CONCURRENCY` | `2` | slots BullMQ |
| `NODE_ENV` | `production` | |

Aucun `DATABASE_URL`, aucun cookie/secret applicatif n'est visible par le worker.
Les limites d'exécution (`limits` du payload, §2) sont posées par le server à
l'enqueue : le worker ne les lit pas dans son environnement (décision D7 côté
compose — les variables `RENDER_*` du service worker ont été retirées).

## 10. Polling du statut côté client (front ↔ server — figé Phase 3, décision D7)

Le front n'est pas maillon de ce contrat (il ne parle qu'au server REST), mais
la convention de polling qui alimente ce pipeline est figée ici pour cohérence :

- **Aperçu rapide (HTML)** : `GET /api/documents/{id}/renders/{jobId}` (ou
  `/api/s/{token}/…`) toutes les **200 ms**, plafonné à **40 essais** (~8 s) ;
  au-delà → erreur « Rendu trop long ». Les jobs HTML sont courts (pandoc
  ~110–150 ms) : l'aperçu doit réagir vite (cible perçue < 300 ms hors debounce).
- **Aperçu fidèle (PDF)** : polling toutes les **1 s**, plafonné à **120 essais**
  (~2 min) ; au-delà → erreur « Compilation trop longue ».
- Chaque frappe annule le cycle précédent (AbortController) et un hash identique
  déjà rendu avec succès n'est pas re-soumis (dédup `sourceHash`, §2) : le
  polling ne redemande jamais un rendu déjà en file (`reused:true`).
- Implémentation : `web/src/preview/useRender.ts` (choix volontaire du front,
  validé par l'orchestrateur en Phase 3). Amélioration ultérieure triviale :
  push `render:done` par message stateless Hocuspocus (prévu au contrat WS sans
  rupture) — le polling disparaîtrait alors.