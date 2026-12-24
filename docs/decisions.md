# Décisions d'architecture (ADR) et épinglage des versions

Statut : **Phase 0 — en attente de validation.**
Complète le résumé condensé de `contracts/architecture.md` §7. Chaque décision est
numérotée (Dn) et référencée par les briefs de sous-agents.

## 0. Politique d'épinglage

- **Paquets npm** : version exacte épinglée (pas de `^`) dans chaque `package.json`,
  verrouillés par `package-lock.json`. Règle : prendre la dernière version **stable**
  vérifiée sur le registry npm le 2026-12-14, **sauf contrainte interoperabilité**
  notée ci-dessous (TypeScript).
- **Images Docker** : tag épinglé au patch près (`x.y.z`), à figer par **digest**
  (`@sha256:…`) à la première construction CI (tâche INFRA). Les tags ci-dessous sont
  les cibles ; le digest exact est ajouté par INFRA.
- **Binaires outillés** (pandoc) : version + suma de contrôle SHA-256 épinglées.

## 1. Runtime (images Docker)

| Composant | Version épinglée | Image / note |
|-----------|------------------|--------------|
| Node.js | **26** (LTS « Lithium », supporté jusqu'au 2029-04-30) | `node:26-bookworm-slim` |
| PostgreSQL | **18** | `postgres:18-alpine` |
| Redis | **8** (AGPLv3) | `redis:8-alpine` — voir D8 (Valkey = drop-in) |
| Caddy | **2.11.9** | `caddy:2.11.9-alpine` |
| TeX Live | **2026** (relu 2026-03-01) | image `texlive/texlive` (tag `full`/`latest-full`, TL 2026) — digest à figer ; INFRA peut amincir |
| Pandoc | **3.14** (2026-11-10) | binaire GitHub releases, SHA-256 épinglé, installé dans l'image worker |
| Polices | `fonts-dejavu`, `fonts-noto` (+ maths) | installées dans l'image worker pour XeLaTeX/`fontspec` |
| LanguageTool | **6.8** (dockerupdate-1, 2026-11-25) | `erikvl87/languagetool:6.8-dockerupdate-1@sha256:4010609d…` — proxy d'orthographe, réseau interne `spellcheck` (D19) |

> Node 26 est le choix : LTS courant, aligné sur la machine hôte (v26.13.1), support
> long. Node 24 reste en maintenance LTS si ever besoin de recul.

## 2. Paquets npm épinglés

### Front (`web/`)

| Paquet | Version |
|--------|---------|
| react / react-dom | 19.3.1 |
| vite | 8.4.3 |
| @vitejs/plugin-react | 6.3.1 |
| codemirror | 6.0.2 |
| @codemirror/state | 6.7.6 |
| @codemirror/view | 6.44.3 |
| @codemirror/lang-markdown | 6.5.3 |
| @codemirror/commands | 6.11.2 |
| @codemirror/autocomplete | 6.20.4 |
| @codemirror/language | 6.13.1 |
| @codemirror/lint | 6.9.8 |
| @codemirror/search | 6.7.3 |
| yjs | 13.6.33 |
| y-protocols | 1.0.7 |
| lib0 | 0.2.121 |
| y-codemirror.next | 0.3.6 |
| @hocuspocus/provider | 4.10.0 |
| pdfjs-dist | 6.5.438 |

### Server (`server/`)

| Paquet | Version |
|--------|---------|
| fastify | 5.12.9 |
| @fastify/cookie | 11.1.5 |
| @fastify/csrf-protection | 8.0.2 |
| @fastify/rate-limit | 11.3.0 |
| @fastify/multipart | 10.1.10 |
| @fastify/static | 11.0.0 |
| @fastify/cors | 11.4.3 (optionnel ; same-origin via Caddy) |
| @hocuspocus/server | 4.10.0 |
| @hocuspocus/common | 4.10.0 |
| @hocuspocus/extension-database | 4.10.0 |
| @hocuspocus/extension-logger | 4.10.0 |
| crossws | 0.4.17 |
| bullmq | 6.7.14 |
| ioredis | 6.1.1 (satisfait le peer BullMQ `>=5.0.0`) |
| pg | 8.23.1 |
| @node-rs/argon2 | 2.2.2 |
| sanitize-html | 2.18.2 |
| zod | 4.6.7 |
| pino | 10.4.0 |

### Worker (`worker/`)

| Paquet | Version |
|--------|---------|
| bullmq | 6.7.14 |
| ioredis | 6.1.1 |
| (pandoc + TeX Live : binaires, voir §1) | — |

### Outillage transverse (racine + chaque workspace)

| Paquet | Version | Note |
|--------|---------|------|
| typescript | **5.9.3** | **PAS 7.0.2** — voir D9 (peer `typescript-eslint` `<6.1.0`) |
| typescript-eslint | 8.75.0 | peer `typescript >=4.8.4 <6.1.0`, `eslint ^8.57‖^9‖^10` |
| eslint | 10.17.0 | flat config (`eslint.config.js`) |
| vitest | 5.1.2 | peer `vite ^6.4‖^7‖^8`, node `^22.12‖^24‖>=26` |
| @testing-library/react | 16.3.3 | |
| jsdom | 31.3.0 | |
| prettier | 3.10.3 | |
| tsx | 4.23.16 | runner TS (dev + CLI worker Phase 1) |
| @types/node | 26.6.12 | |
| @types/pg | 8.23.1 | |
| dotenv | 18.0.10 | optionnel (scripts locaux hors compose) |

## 3. ADR détaillés

### D1 — Monorepo npm workspaces, dépôt unique
Cinq sous-agents (RENDU, BACKEND, FRONT, INFRA, SECURITE) travaillent sur des
contrats communs dans des dossiers voisins ; un dépôt unique permet des commits
atomiques inter-dossiers et une version d'ensemble. npm workspaces (pas pnpm) :
npm est présent dans toutes les images `node:*` et évite un outil de plus sur la
machine hôte (où npm est absent mais useless pour les builds conteneurisés).

### D2 — Hocuspocus 4 attaché à Fastify via crossws (process unique `server`)
Hocuspocus v4 expose `new Hocuspocus({...})` + `handleConnection()` et documente
l'attachement à un serveur HTTP existant par l'adapter `crossws/adapters/node` monté
sur l'événement `upgrade`. Bénéfices : authentification unifiée (cookie de session
partagé API/WS), un seul process applicatif, un seul artefact à builder. Le worker
reste séparé pour l'isolation LaTeX, pas pour la collaboration.
**Point de vérification (brief BACKEND)** : confirmer que `onAuthenticate` se déclenche
bien en mode attaché (il est piloté par le message d'auth du provider, donc oui) ;
repli documenté : pré-authentification dans le hook `open` de crossws.

### D3 — `yjs_state BYTEA` comme source de vérité ; `content_md` dérivé
La doc Hocuspocus impose de stocker le Y.Doc en **binaire** (pas en JSON) pour
préserver l'historique CRDT. `yjs_state` = snapshot `Y.encodeStateAsUpdateV2`.
`content_md` = snapshot texte régénéré depuis le binaire (export `.md`, recherche),
jamais écrit par le client. En cas de divergence, `yjs_state` gagne.

### D4 — Sessions opaques hachées en base (pas de JWT)
Jeton cookie 256 bits, stocké haché (SHA-256). Révocation immédiate (suppression de
ligne), expiration glissante, CSRF par double-submit (`@fastify/csrf-protection`).
Pas de refresh token, pas de statelessness à gérer.

### D5 — Jetons de partage stockés hachés
Jeton URL ≥ 128 bits (32 octets, base64url 43 car.) généré côté server, retourné une
fois, stocké haché. Fuite de la base ≠ fuite des liens. Résolution par
`SHA-256(jeton)` → index unique.

### D6 — Rendu 100 % worker (HTML inclus), repli en process si la mesure l'exige
Tous les rendus passent par le worker isolé (mêmes filtres Lua pour HTML et PDF,
isolation uniforme). **Mais** la cible « aperçu < 300 ms » pourrait être mangée par
l'aller-retour file+volume. La Phase 1 mesure d'abord ; si le HTML dépasse la cible,
le server peut exécuter pandoc-HTML **en direct** (le contrat `render-job.md` ne bouge
pas — le payload est identique, seul le transport change). Le HTML n'exige ni TeX Live
ni isolation LaTeX forte, le repli est sûr.

### D7 — Polling du statut de compilation (pas de push WS) en v1
Le front police `GET /renders/{jobId}` (~1 s) après la compilation. Plus simple,
découplé. Amélioration triviale ultérieure : message stateless Hocuspocus
`render:done` (le contrat WS le prévoit sans rupture).

### D8 — Redis 8 (AGPLv3), Valkey en alternative
La stack imposée dit « Redis ». Redis 8 est de nouveau open source (AGPLv3). Valkey
(BSD, fork Linux Foundation) est un drop-in compatible BullMQ si l'AGPL dérangeait —
non le cas pour un self-hosting. On reste sur `redis:8-alpine`.

### D9 — TypeScript 5.9.3 (pas 7.0.2)
`typescript-eslint` 8.75.0 (dernier) déclare le peer `typescript >=4.8.4 <6.1.0` :
**TS 7.0.2 casse le lint type-aware**. TS 7 (compilateur natif Go) est la `latest`,
mais l'écosystème outillage n'est pas aligné. On épinglé 5.9.3 (dernier 5.x), supporté
par toute la chaîne. Upgrade vers TS 7 dès que `typescript-eslint` le permet.

### D10 — `npm` (workspaces) plutôt que pnpm/turbo
Un seul gestionnaire, présent partout (images node). Workspaces npm suffisent pour un
monorepo de 4 packages applicatifs. Pas de turbo/nx en v1 (coût de setup disproportionné).

### D11 — Aperçu HTML autonome (images inlinées en `data:`)
L'iframe d'aperçu est sandboxée avec CSP stricte ; pas de requête réseau depuis elle.
Les images sont inlinées en `data:` URI par le worker (borne de taille globale par
rendu, au-delà → placeholders). Le PDF intègre naturally les images via LaTeX.

### D12 — Sécurité LaTeX en couches
1. Isolation conteneur (protection principale) : non-root, FS ro, tmpfs, sans réseau,
   limites CPU/mém/PID/durée.
2. `xelatex -no-shell-escape` + `openin_any=p` + `openout_any=p` (texmf.cnf worker).
3. Pandoc `--sandbox` + `-raw_tex-raw_attribute` + neutralisation du HTML brut.
4. Filtre Lua `safety.lua` sur les commandes TeX dangereuses dans les nœuds `Math`
   et blocs bruts (défense en profondeur).
Chaque couche est testée offensivement par SECURITE (phase 4).
### D13 — Template PDF : dépôt Erinnom/pdf-template (révision figée)
L'export PDF utilise le template pandoc du dépôt public
`Erinnom/pdf-template` (`template.latex` + `template-style.sty` + `callouts.lua`),
repris tel quel dans `worker/style/` et `worker/filters/` avec en-tête de provenance
et commit épinglé `df035dec` (2026-12-01, « Fix compilation errors for TeX Live
2026+ » — compatible avec l'image texlive/texlive du worker ; polices Carlito /
Latin Modern Mono / TeX Gyre Pagella Math déjà présentes dans cette image).
Conséquences : la syntaxe d'admonitions du contrat (`.info/.warning/.danger/.tip`)
est mappée sur les environnements tcolorbox du template par `admonition.lua` ;
la syntaxe native du template (`note/tip/warning/important`) est acceptée en plus ;
`--highlight-style=tango` (jeu de couleurs documenté par le template). Le `.sty`
interne `notebook.sty` est supprimé. Mise à jour future = remplacer les trois
fichiers vendorés (sha256 consignés dans les en-têtes) + rejouer les tests worker.
Emplacement depuis D14 : `worker/style/themes/default/` (les en-têtes de provenance
et les sha256 sont inchangés).

### D14 — Registre de thèmes PDF (worker/style/themes/)
Le style PDF est sélectionnable par document via la clé frontmatter `theme:`.
Structure : `worker/style/themes/<slug>/` contient `template.latex` +
`template-style.sty` (noms **conservés** pour TEXINPUTS/--resource-path) et peut
porter des `filters/*.lua` supplémentaires (appliqués après les filtres globaux,
avant `safety.lua`). Le thème `default` est le template vendoré D13 déplacé tel
quel (git mv, provenance/sha256 conservés) ; `sobre` est un premier thème
dérivé (monochrome noir/blanc, titres sobres, admonitions en encadrés fins
identiques, tableaux à règles fines — mêmes environnements et macros `tpl*` que
le contrat, donc filtres globaux inchangés).
Sélection (worker/src/render.ts) : parsing de la clé `theme:` par regex simple
(premier bloc `---…---`, clé racine non indentée, valeur nue ou entre guillemets,
`[A-Za-z0-9_-]`) ; **allowlist = noms des dossiers** sous `themes/` (ajouter un
thème = créer son dossier) ; clé absente ou inconnue → `default` (jamais d'erreur).
Le dossier du thème est utilisé pour `--template`, `--resource-path`, `TEXINPUTS`
et le montage podman en lecture seule. Coût : un dossier par thème, zéro config.
HTML inchangé (le thème ne pilote que le PDF ; `preview.css` reste global).

### D15 — Images distantes téléchargées par le serveur au rendu (SSRF borné)
Le worker n'a pas de réseau sortant (architecture §6) : une image référencée par URL
dans le markdown serait sinon toujours un placeholder. Le **server** télécharge donc
les images distantes à l'enqueue du job (`server/src/render/remote-images.ts`) :
scan du markdown (`![…](https://…)` y compris `<…>` + titre, `<img src="…">`),
téléchargement borné, stockage comme asset ordinaire, réécriture du markdown **du
job** en `asset:<id>` (le document stocké et le client gardent leurs URLs ;
`sourceHash` reste celui du markdown client → dédup inchangée).

- **SSRF** : le server est exposé via Caddy et joint le réseau interne — après
  résolution DNS, toute adresse privé/boucle/liens-local est rejetée (127.0.0.0/8,
  10/8, 172.16/12, 192.168/16, 169.254/16, 0.0.0.0/8, ::1, fc00::/7, fe80::/10,
  formes mappées `::ffff:a.b.c.d` incluses), re-vérifiée à chaque saut de
  redirection (max 3, ~10 s/saut). Risque résiduel assumé : **DNS rebinding**
  (vérifier-puis-se-connecter, deux résolutions distinctes possibles) — la
  mitigation complète (connect-by-IP + Host header) complexifierait le fetch sans
  rapport bénéfice/coût en v1 ; un hôte résolant en boucle puis en public ne
  sonde le réseau qu'au second cas.
- **Types/tailles** : content-type non image refusé (octet-stream toléré, type par
  défaut de CDN) ; les **magic bytes tranchent** (PNG/JPEG/GIF/WebP, comme l'upload) ;
  ≤ 5 MiO/image (borne upload), ≤ 50 URLs téléchargées par job (aligné
  `MAX_IMAGES_PER_DOC` du worker), ≤ 200 images par document (aligné upload).
- **id déterministe** : préfixe 12 car. de `sha256("<documentId>:<url>")` formaté en
  UUID. **Divergence par rapport au brief initial** (`sha256(url)` seul) :
  `assets.id` est une clé primaire **globale** — deux documents référençant la même
  URL se marcheraient sur l'id, et le fichier est de toute façon stocké par document
  (`uploads/<document_id>/…`) ; le hash scopé par document rend le cache
  frappe-frappe (« même document → pas de re-téléchargement ») cohérent avec le
  schéma. Collision jugée négligeable (48 bits de préfixe).
- **Tolérance** : tout échec (DNS, SSRF, timeout, statut, type, taille, budget)
  laisse l'URL telle quelle → placeholder `[image bloquée]` côté worker ; la
  résolution ne fait **jamais** échouer l'enqueue ni le rendu (log `console.warn`).
- **Trappes de test** : `REMOTE_IMAGE_ALLOW_HTTP` / `REMOTE_IMAGE_ALLOW_PRIVATE`
  (défaut false en production : https + adresses publiques uniquement). Le serveur
  node:http des tests est joint en http sur 127.0.0.1 → les deux flags sont activés
  par la fixture (`server/test/helpers.ts`) ; le rejet SSRF est couvert par
  surcharge explicite + tests unitaires de `isPrivateAddress`.
- Alternative écartée : laisser le front ré-encoder les images en `data:` —
  paierait le téléchargement à chaque frappe côté client et gonflerait le payload
  (2 MiB max) ; le cache server par (document, URL) ne re-télécharge qu'à la première
  référence.

### D16 — Les documents appartiennent à des projets
La page principale authentifiée devient « Mes Projets » : un utilisateur organise
ses documents en **projets** (conteneurs nommés). Migration `002_projects.sql` :
table `projects` (owner en cascade, nom 1..80, horodatages) +
`documents.project_id` nullable ; la page principale (`/dashboard`) liste les
projets (nom, nombre de documents, date de modification), et la vue projet
(`/projects/:id`) ne liste QUE les documents de ce projet — aucun écrasement
inter-projets nulle part (liste, arborescence latérale incluse).

- **Projet par défaut « Mes documents »** : créé À LA DEMANDE
  (`ensureDefaultProject` — projet le plus ancien de l'utilisateur, sinon création)
  au premier `GET /api/projects` ou à la première création de document sans
  projet ; la migration backfill le même projet pour les comptes existants et
  n'attache que des documents SANS projet (`WHERE project_id IS NULL`), la
  migration étant gardée (`IF NOT EXISTS`) pour rester rejouable. Choix assumé :
  pas de hook à l'inscription — un compte neuf n'a pas besoin d'un projet avant
  sa première interaction ; race tolérée (deux créations concurrentes → deux
  projets, le plus ancien faisant foi).
- **Création de document** : projet obligatoire — `projectId` explicite
  (propriété vérifiée, sinon 404) ou le projet le plus ancien de l'utilisateur
  par défaut. **Déplacement** : `PATCH /api/documents/:id` accepte `projectId`
  (au moins un champ avec `title`).
- **Suppression de projet** : **cascade** (décision utilisateur 2026-12-18 —
  remplace la réaffectation v1 ci-dessous) : documents du projet (y compris
  ceux à la corbeille), assets, jobs de rendu et partages du projet sont
  supprimés (transaction unique, `FOR UPDATE`) ; la route purge les dossiers
  d'images UPLOADS_DIR/<document>. FK `documents.project_id` passée
  `ON DELETE CASCADE` (migration 004) — filet pour une suppression SQL
  directe. Si c'était le dernier projet, « Mes documents » est recréé à la
  demande au prochain `GET /api/projects`.
  (v1, remplacée : réaffectation au projet le plus ancien restant, jamais de
  cascade sur les documents.)
- **Confidentialité** : projet d'autrui → 404 (indistinguable d'un inexistant).
- **Front** : « Mes Projets » (`/dashboard`) : créer/renommer/supprimer (avec
  confirmation) ; vue projet : documents du projet + « Nouveau document » (crée
  dans CE projet) ; page document : fil d'Ariane « Projets › <projet> ›
  <document> » + sélecteur natif « Déplacer vers… » ; l'invité (`/s/:token`) ne
  voit aucun arbre de projets.
- Alternative écartée : projet obligatoire à la création (pas de défaut) —
  rendrait l'API pénible pour un client automatisé et l'UX « créer un document »
  sans choix ; le défaut « premier projet » garde le parcours le plus court.

### D17 — Le partage porte sur le projet ; suppression de l'étape « Mes documents »
L'utilisateur demande (2026-12-17) : cliquer sur un projet ouvre **directement un
éditeur** (plus d'écran intermédiaire listant les documents), et un lien de partage
ouvre **le PROJET entier** — tous ses documents, présents et à venir.

- **Redirection** : `/projects/:id` ouvre le document **le plus récemment modifié**
  (`listDocuments` trié `updated_at DESC`) ; projet vide → création d'un document
  « Sans titre » DANS le projet puis ouverture ; projet introuvable (ou d'autrui —
  404, confidentialité D16) → message + retour « Mes Projets ». La vue liste de
  l'ancien `ProjectPage` disparaît : l'arborescence des documents vit dans la
  `TreeSidebar` de la page document, et « Nouveau document » est un bouton de la
  page document. **Remplace** le point « Front : vue projet » de D16 (le reste de
  D16 — projets, déplacement, confidentialité — inchangé).
- **Schéma** : migration `003_share_project.sql` — `shares.project_id` (FK projects,
  ON DELETE CASCADE) remplace `shares.document_id` ; rétro-migration depuis le
  document pointé (repli : projet le plus ancien du propriétaire) ; **déduplication
  au plus grossier par projet** — en cas de divergence, le lien **le plus récent**
  est conservé (`created_at` décroissant, puis `last_used_at`, puis `id` pour un
  résultat déterministe), les autres sont supprimés (jetons révoqués de fait) ;
  puis NOT NULL + index projet + suppression de la colonne. Migration rejouable.
- **Routes** : `/api/projects/:id/shares` (list/create/revoke) ; l'ancienne route
  document disparaît. Partage d'un projet d'autrui → 404 (D16). Limite 50 liens
  actifs **par projet**.
- **Invité `/s/:token`** : la résolution renvoie le projet et la liste de TOUS ses
  documents ; le client ouvre le plus récemment modifié et **bascule de document
  sans re-authentification** (même jeton, nouveau provider). Le rôle s'applique à
  tout le projet ; un document créé après le partage est automatiquement accessible ;
  un document HORS projet → 403 ; le rendu invité accepte un `documentId`
  facultatif (validé contre le projet). Listing des images d'un document =
  partage actif dont le projet contient le document.
- **Révocation** : porte sur le projet tout entier, à chaud (même mécanisme
  pub/sub `share:revoked:<shareId>` qu'avant — la clé étant le shareId, rien n'a
  eu besoin d'être refondu).
- Alternative écartée : garder le partage au document et n'ajouter qu'une option
  « partager le projet » — deux mécanismes à maintenir, et l'utilisateur voulait
  UN parcours : un lien = le projet.

### D18 — Démarrage à vide : aucun projet pré-créé pour un compte neuf
L'utilisateur demande (2026-12-21) : un nouvel utilisateur inscrit doit commencer
sur une session **vide** — pas de projet « Mes documents » pré-créé.

- **Server** : `GET /api/projects` ne déclenche plus `ensureDefaultProject` —
  la liste d'un compte neuf est vide ; le tableau de bord affiche l'état vide
  conçu (`projects-empty`, déjà en place côté front).
- **Repli conservé** : `ensureDefaultProject` n'est appelé QUE par la création
  d'un document SANS `projectId` (routes/documents) — un client automatisé qui
  crée un document sans projet obtient toujours « Mes documents » à la demande.
- **Remplace** le point « la liste n'est jamais vide » de D16 (le reste de D16 —
  projets, déplacement, confidentialité — inchangé).
- Alternative écartée : cacher le projet par défaut côté front — la création
  fantôme subsisterait en base et réapparaîtrait au premier partage/import.

### D19 — Orthographe LanguageTool : proxy serveur, air-gap par conception
L'utilisateur demande (2026-12-21) une correction orthographique « qui doit
fonctionner en air gap, sans connexion internet ».

- **Image épinglée** : `docker.io/erikvl87/languagetool:6.8-dockerupdate-1`
  par digest (`@sha256:4010609d…`, index OCI multi-arch) — image dérivée des
  releases officielles LanguageTool (alpine + JRE 17 headless, utilisateur
  non-root, curl embarqué). Procédure air-gap documentée (README « Mode
  air-gap ») : `docker save` sur une machine connectée, `docker load` sur la
  machine isolée — AUCUN appel réseau au runtime.
- **Réseau interne** : nouveau réseau compose `spellcheck` (`internal: true`,
  aucune sortie Internet, comme `render`) ; seul le server le rejoint. Le
  navigateur ne parle QU'à son propre origin (CSP propre, pas de CORS).
- **Proxy serveur** : `POST /api/spellcheck` (session) et
  `POST /api/s/:token/spellcheck` (invité, jeton = preuve) relaient vers
  `LANGUAGETOOL_URL` (défaut `http://languagetool:8010`) ; texte borné
  (200 ko), langue validée (défaut `fr`, suivi du champ YAML `lang` du
  document), suggestions plafonnées à 5, matches à 200. Encodage
  `application/x-www-form-urlencoded` : le HTTPServer embarqué de LT 6.8
  (`org.languagetool.server.HTTPServer`, pas Tomcat) ne parse PAS le
  multipart — « Missing 'text' or 'data' parameter » vérifié avec curl `-F`
  ET undici (2026-12-21).
- **Dégradation gracieuse** : toute panne LT (DNS, timeout 15 s, HTTP non-2xx,
  JSON invalide) → `200 { available: false, matches: [] }` — l'édition
  continue, jamais de 5xx. `GET /api/health` expose `spellcheck: ok|down`
  (informatif : ne dégrade jamais le 200). 15 s : le PREMIER check après
  démarrage de LT charge les modèles de langue (7 s+ mesurés à froid).
- **Front** : extension `@codemirror/lint` (déjà dépendance) — debounce
  750 ms, squiggles rouge (orthographe pure) / orange (grammaire, style),
  tooltips avec actions de remplacement rapide (clic → correction). Jamais en
  lecture seule.
- **Ressources** : JVM bornée (`Java_Xms=256m`, `Java_Xmx=1g`), limites
  compose `1 CPU / 2 GiB / 256 pids` — ajustables selon la charge. Un check
  sur 150 ko+ de texte a tué un conteneur borné à 1 GiB (OOM mesuré
  2026-12-21) : les modèles de langue vivent dans le heap.
- Alternatives écartées : appel direct navigateur → LanguageTool (CORS +
  fuite de l'adresse du conteneur + pas d'air-gap propre) ; correcteur
  natif du navigateur (qualité insuffisante en français, dépend de
  l'installation de l'utilisateur).

### D20 — Double-clic sur l'aperçu → curseur dans la source (2026-12-21)

Exigence utilisateur : « Lorsque je double clic sur un élément du visuel
compilé (rapide et fidèle) alors l'éditeur place mon curseur exactement là
dans le code markdown. »

- **Mapping 100 % client** (`web/src/preview/source-map.ts`) : ni le HTML de
  pandoc ni le PDF ne portent de positions source. On compare donc des TEXTES
  normalisés : `canonizeSource` retire la syntaxe Markdown (titres, listes,
  citations, clôtures, HR, frontmatter, emphases, liens, images, notes…) en
  conservant un tableau caractère → offset ; `normalizeRendered` replie la
  typographie pandoc (guillemets courbes, tirets, élisions, espaces
  insécables) pour rendre les deux côtés comparables.
- **Désambiguïsation** : le texte du BLOC cliqué (paragraphe, ligne de liste…)
  fournit le contexte ; le mot sélectionné par le navigateur au double-clic
  (sélection native) donne le focus exact. Replis progressifs : chiffres
  retirés (renvois de notes exposants collés au texte), plus long préfixe puis
  plus long suffixe de mots (textes décoratifs rendus, ex. « Page 3 — … »).
  Sans aucun match : le double-clic ne fait rien (jamais de curseur au hasard).
- **Cible = `body` de l'éditeur** (Y.Text), PAS le markdown composé : les
  offsets doivent vivre dans les coordonnées de l'éditeur (`source` passé aux
  deux aperçus depuis DocPage/GuestPage ; `handleGotoSource` pose la
  sélection, défile et met le focus).
- **Aperçu rapide** : listener `dblclick` dans le document de l'iframe
  (same-origin, sans allow-scripts) ; `guardPreviewClick` s'écarte désormais
  sur `detail > 1` — un double-clic sur un lien n'ouvre plus deux onglets.
- **Aperçu fidèle** : couche de texte INVISIBLE par page (`nb-pdf-textlayer`,
  un span transparent par `TextItem` aux coordonnées écran) — test de clic +
  sélection native du mot, sans toucher au rendu canvas. La ligne est
  reconstruite depuis les items de même ligne de base (réinsertion d'espaces
  au-delà d'un écart significatif — le justifiage étire les espaces, le
  crénage reste < 1 px). Le PDF ne portant aucune position source, c'est le
  SEUL moyen d'atteindre l'exactitude demandée.
- Alternatives écartées : positions portées par le worker (exigeait des
  modifications pandoc/Lua + PDF introuvable à la lecture) ; attribution de
  zones par page PDF (fragile aux sauts de ligne) ; double-clic = sélection
  seule (ne remplit pas l'exigence « exactement là »).

### D21 — Commandes de définition TeX : filtrage restreint aux nœuds Math (2026-12-22)

Bug constaté : « 1.31.45 tablenone » typeseté au-dessus des tableaux, à la
fois dans le rendu fidèle et dans le PDF (le rendu fidèle EST le PDF via
pdfjs — un seul pipeline LaTeX concerned, cf. `FaithfulPreview.tsx`).

Diagnostic (reproduction dans l'image worker, pipeline complet + extraction
`pdftotext`) :

- `safety.lua` (contrat §6) scrubbe `\def`/`\renewcommand` dans les blocs
  bruts. Or sous `--from=markdown-raw_tex-raw_attribute` le reader ne
  produit AUCUN bloc brut latex (vérifié : `\begin{center}` → simples `Str`,
  ```` ```{=latex} ```` → `Code` nu) : les seuls blocs bruts présents quand
  `safety` tourne sont émis par les FILTERS AMONT.
- `callouts.lua` émet `\renewcommand{\arraystretch}{1.45}` (mécanique des
  tableaux) → scrubbed en `{\arraystretch}{1.45}` → « 1.3 » (valeur posée par
  le `.sty`) + « 1.45 » = `1.31.45`.
- Le writer pandoc (invoqué par `callouts.lua` via `pandoc.write`) émet
  `{\def\LTcaptype{none}` → scrubbed en `{\LTcaptype{none}` → « table »
  (expansion de `\providecommand\LTcaptype{table}` de longtable.sty) +
  « none » = `tablenone`.
- Artefact adjacent de la même famille : l'entête courante affichait
  « 0 Document » — `\sectionmark` typesetait `\thesection` (= 0) alors que
  `secnumdepth=-\maxdimen` (numérotation désactivée, défaut).

Décisions :

- **Contrat §6 amendé** : les commandes de DÉFINITION (`\def`,
  `\renewcommand`, `\newcommand`, `\let`) ne sont filtrées que dans les
  nœuds `Math` (où l'utilisateur peut réellement les injecter :
  `$\def\x{1}$`). Les commandes E/S + expansion (`\input`, `\write`,
  `\catcode`, `\csname`…) restent filtrées partout (Math + blocs bruts).
- **`sectionmark` des deux thèmes** : le numéro de section ne devient
  `\markright` que si `\c@secnumdepth ≥ 0` ; sinon titre seul.
- Alternatives écartées : réécriture de `callouts.lua` en `\@namedef`
  (invisibilise le scrub mais ne règle pas le code utilisateur verbatim
  avec `\def`, et masque le vrai problème : le scrub porte sur du texte
  filtre-généré, pas utilisateur) ; retrait de `\def` de la liste contrat
  sans amendment (le contrat doit décrire la réalité).
- Vérifié : reproduction worker-image avant/après (`pdftotext` propre,
  numérotation activée toujours « 1 Document » / « 1.1 Section un »), suite
  worker 58/58.

### D22 — Code et images exclus de LanguageTool (2026-12-22)

Exigence utilisateur : « Ne pas fournir les blocs de code, les images à
language tool ».

- **Stratégie du vidage** (`web/src/editor/spellcheck.ts`,
  `stripForSpellcheck`) : chaque caractère exclu devient un espace
  (`\n` préservés pour la structure paragraphique). Longueur et positions
  inchangées → les offsets des matches LT restent alignés sur les
  positions CM6 (UTF-16) : `toDiagnostics` est inchangé, AUCUN remapping
  (alternative écartée : remapper des offsets décalés — fragile, LT peut
  matcher à cheval sur une région vidée).
- **Code = arbre de syntaxe lezer** (le parseur markdown de l'éditeur est
  toujours présent) : `FencedCode`, `CodeBlock`, `InlineCode` — CommonMark
  exact (clôtures avec info, clôture plus longue que l'ouverture, blocs
  indentés en contexte liste/paragraphe). Regex écartée : shebangs,
  clôtures inégales, indentation en liste.
- **Images = regex** (lezer-markdown n'a pas de nœud Image) : inline
  `![alt](src)`, référence `![alt][ref]` / `![alt][]`, raccourci `![alt]`,
  HTML `<img …>`. Les chevauchements (regex image DANS un bloc code) sont
  fusionnés avant le vidage.
- Document entièrement composé de code/images → chaîne vide → aucun appel
  LT. Paires surrogates : `split('')` au niveau unité UTF-16, longueur
  exactement préservée.
- Le proxy server est transparent (il transfère le texte vidé tel quel) ;
  les chemins utilisateur et invité partagent le même linter client.

### D23 — Légendes pour les blocs de code (2026-12-22)

Exigence utilisateur : « Pas de caption disponible pour les blocs de
code ». Syntaxe retenue : l'attribut pandoc natif
```` ```{caption="Ma légende" .lang} ```` (attributs séparés par des
ESPACES — la virgule n'existe pas dans la syntaxe d'attributs pandoc).

- **LaTeX** : bandeau titré « Listing N. … » via un nouvel environnement
  `codeboxtitled` (tcolorbox, compteur `tplcode`, `template-style.sty`
  des deux thèmes). Blocs SANS langage : raw `codeboxtitled` + Verbatim
  (chemin callouts.lua existant). Blocs AVEC langage : le nœud est rendu
  par le writer pandoc (`pandoc.write` sur le nœud seul — pas de
  re-parsing, les filtres ont déjà tourné), puis le wrapper `Shaded`
  (redéfini en `codebox` par le template) est remplacé par
  `codeboxtitled[titre]` : pas de double encadré.
- **HTML** : `pandoc.Figure(blocks, caption)` — writer natif
  `figure`/`figcaption` ; `preview.css` ajoute un compteur `nbcode` et
  le libellé « Listing N. » (`figure:has(> .sourceCode)` et
  `figure:has(> pre)` couvrent les deux formes du writer).
- **Piège de template découvert** : pandoc ne remplit
  `highlighting-macros` que s'il reste des `CodeBlock` dans l'AST. Quand
  TOUS les blocs de code d'un document portent une caption (convertis en
  raw par callouts.lua), la variable est vide → `\KeywordTok` & co et
  l'environnement `Highlighting` indéfinis (compilation KO). Correctif :
  branch `$else$` dans les deux `template.latex` avec le jeu tango figé
  (worker épinglé sur `--highlight-style=tango`), et
  `\DefineVerbatimEnvironment{Highlighting}` + `\renewenvironment{Shaded}`
  sortent du `$if$` (toujours définis, sans effet de bord).
- `pandoc.Figure` : signature vérifiée empiriquement =
  `Figure(blocks, caption)` (PAS `Figure(caption, blocks)`).
- Tests e2e : nouveau bloc « légendes de blocs de code » (PDF + HTML,
  cas limite tout-légendé = repli tango) ; fixture `reference.md` :
  bloc lua légendé (couvre le chemin mixte où la variable est remplie).

### D24 — Instance auto-administrée : /launchpad, admin, inscription (2026-12-22)

Exigences utilisateur : « premier lancement : un assistant `/launchpad` pour
créer l'unique administrateur (instance vide) ; ensuite plus jamais ; un
administrateur est un utilisateur classique avec un panneau d'administration
(gérer les comptes : supprimer, changer le mot de passe ; état du SSO) ;
pouvoir désactiver l'inscription ».

- **Premier compte = administrateur** : sur instance VIDE, le premier
  `POST /api/auth/register` pose `is_admin = true` (migration 005). Pas de
  compte « admin » séparé, pas de mot de passe d'amorçage : l'admin est un
  utilisateur normal (mêmes droits sur ses documents).
- **Assistant `/launchpad`** : route index du SPA → l'assistant consult
  `GET /api/admin/status` (PUBLIC : `instanceEmpty`, `registrationEnabled`,
  `oidcEnabled`, `isAdmin` si session). Instance vide → formulaire de
  création du premier compte ; sinon redirection (/dashboard si session,
  /login sinon). La page n'est donc qu'un carrefour après le premier
  lancement — « ensuite plus jamais » tenus par l'état, pas par un drapeau.
- **Inscription** : clé `settings.registration_enabled` (table `settings`
  clé/valeur, défaut `true`), basculée par `PATCH /api/admin/settings`.
  Fermée → 403 à l'inscription **sauf instance vide** (priorité à
  l'assistant : un lancement neuf reste ammorçable même si la clé dit
  « false »). Le front masque le lien « Créer un compte » le cas échéant.
- **Panneau `/admin`** (isAdmin) : liste des comptes, (ré)initialisation de
  mot de passe (`POST /api/admin/users/{id}/password` — fonctionne aussi
  pour les comptes SSO), suppression (`DELETE /api/admin/users/{id}` —
  cascade SQL + purge best-effort des dossiers d'images ; 409 soi-même et
  dernier admin). Convention D16 : `/api/admin/*` renvoie 404/403 sans
  énumération.
- **Suppression de compte** : cascade (projets possédés, documents, assets,
  jobs, partages, adhésions D26) ; l'utilisateur quitte les projets où il
  était membre.

### D25 — SSO OIDC maison (auth code + PKCE), configuré par env (2026-12-22)

Exigences utilisateur : « OIDC SSO ; configuration par variables
d'environnement uniquement ; une connexion réussie CRÉE le compte
(auto-provisioning), ou RATTACHE l'identité si l'email correspond à un
compte existant — les deux connexions coexistent ».

- **Client OIDC écrit à la main** (`server/src/lib/oidc.ts`) : aucune
  dépendance ajoutée (règle d'épinglage) — authorization code + **PKCE
  S256**, découverte `/.well-known/openid-configuration` (cache 1 h),
  JWKS (cache 10 min), vérification `id_token` **RS256 uniquement** via
  `node:crypto` (iss/aud/exp/nonce), userinfo en repli si l'email manque.
  Bibliothèque écartée : surface minimale suffisante + contrôle total.
- **État du flux** : `state`, `nonce`, `verifier` et la cible `next` dans
  un cookie httpOnly `nb_oidc` (10 min). Erreurs → redirections
  `/login?error=oidc|state|noemail` (navigation navigateur, pas de JSON).
  `next` interne uniquement (anti open-redirect).
- **Configuration** : variables d'environnement
  (`OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`,
  `OIDC_SCOPES`, `OIDC_REDIRECT_URI` — défaut dérivé de l'origine publique) ;
  le SSO est ACTIF dès que issuer + client_id sont renseignés. Aucune table,
  aucune UI d'édition : le panneau admin n'affiche que l'état.
- **Provisioning** : identité `(issuer, subject)` connue → connexion ;
  email déjà connu → rattachement (`user_identities`) au compte existant ;
  sinon création du compte SANS mot de passe local
  (`password_hash NULL`, migration 005), pseudo dérivé du profil IdP.
  Connexion par mot de passe refusée (401) sur les comptes purement SSO —
  un admin peut leur en attribuer un.
- **RS256 uniquement** : alg figée (pas d'alg confusion `none`/HS*, clé
  asymétrique seule). JWKS mise en cache avec TTL, invalidation sur
  `kid` inconnu.

### D26 — Partage de projets entre utilisateurs inscrits (membres) (2026-12-22)

Exigences utilisateur : « partager un projet avec d'autres utilisateurs
inscrits ; rôles read / write / manage + transfert de propriété ; section
« Partagés avec moi » au tableau de bord ; quitter un projet ».

- **`project_members`** (migration 006) : PRIMARY KEY
  `(project_id, user_id)`, rôle `CHECK IN ('read','write','manage')`. Le
  propriétaire reste `projects.owner_id` — quatrième rôle IMPLICITE au-dess
  de manage (ROLE_RANK côté app, `lib/guard.ts`) ; il ne figure jamais dans
  la table. L'adhésion ouvre TOUS les documents du projet, présents et à
  venir (comme un lien de partage, mais entre comptes).
- **Accès** : `requireProjectAccess` / `requireProjectRole` appliqués aux
  routes documents, assets, rendu et partages ; `GET /api/documents` inclut
  les documents des projets où l'utilisateur est membre. Confidentialité
  D16 conservée : sans accès, tout est 404.
- **Gestion** : ajout par email (compte inscrit requis — sinon 404, pas
  d'énumération), changement de rôle, retrait : propriétaire ou `manage`.
  Renommage du projet : `manage`. **Suppression du projet : propriétaire
  uniquement** (403 pour un `manage` — il gère, il ne détruit pas).
- **Transfert** : `POST …/transfer` (propriétaire → membre) ; l'ancien
  propriétaire devient membre `manage` (transaction : update owner +
  upsert adhésion). **Quitter** : `DELETE …/members/me` (409 si
  propriétaire).
- **WS** : l'authentification Hocuspocus vérifie l'adhésion AVANT le repli
  sur le lien de partage — `read` → scope `readonly`, `write`/`manage` →
  `read-write`, sans accès → 4403.
- **Front** : section « Partagés avec moi » au dashboard (propriétaire,
  rôle, quitter) ; page `/share/:id` étendue : membres (ajout/rôle/retrait/
  transfert) + quitter ; liens de partage inchangés (D17). L'ajout de membre
  propose des SUGGESTIONS : dès 3 caractères saisis, `GET
  /api/users/search?q=…` (session, 3–64 caractères, 10 résultats max,
  champs limités à id/email/pseudo) renvoie les comptes correspondants
  (pseudo ou email) ; le clic remplit l'email — la saisie libre d'un email
  reste possible (compte inscrit requis, 404 sinon).
- **Cascades** : projet supprimé → adhésions ; compte supprimé (admin) →
  l'utilisateur quitte tous ses projets membres.

### D27 — OIDC : `code_verifier` transmis au endpoint de token (2026-12-24)

Constat post-V1.1.0 : le callback `/api/oidc/callback` échangait le code
contre un token SANS renvoyer le `code_verifier` PKCE dans le corps de la
requête POST vers le endpoint de token — la vérification PKCE échouait côté
provider (challenge S256 enregistré à `/authorize`, jamais presented).

- `exchangeCode` prend désormais `codeVerifier` et l'envoie en
  `code_verifier` dans le body ; `client_secret` n'est envoyé que s'il est
  non vide (clients publics PKCE-only).
- Le verifier stocké dans le cookie HttpOnly à `/authorize` est relu et
  passé tel quel au callback. Flux S256 préservé ; test étendu
  (`test/oidc.test.ts`) : le body capturé du token-endpoint porte un
  `code_verifier` cohérent avec le challenge de `/authorize`.

### D28 — Rôle EFFECTIF du document : `myRole` (2026-12-24)

Bug d'accès : un membre « write » d'un projet partagé voyait ses documents
en LECTURE SEULE — le front comparait `doc.ownerId !== user.id` seul, alors
que le server (WS + REST) accordait déjà les bons droits via l'adhésion
(D26).

- `getDocument(pool, id, userId?) : LEFT JOIN project_members` calcule
  `my_role` : `owner` IMPLICITE (propriétaire du document OU du projet —
  le propriétaire n'est pas membre de son propre projet), sinon le rôle
  membre ; `null` si `userId` omis (appels internes : Hocuspocus, guest).
- `GET /api/documents/:id` expose `myRole` ; le PATCH renvoie aussi la ligne
  FRAÎCHE (avec rôle) pour que l'état du front ne régresse pas au renommage.
- Front : `canEdit = myRole ∈ {owner, write, manage}`. Le vrai garde-fou
  reste côté server.

### D29 — Visibilité PROPRIÉTAIRE des documents du projet (2026-12-24)

Bug : un document créé par un MEMBRE dans le projet du propriétaire lui
était invisible — `listDocuments` ne couvrait que `owner_id` du document +
adhésion membre, or le propriétaire n'est pas « membre » de son propre
projet.

- Clause ajoutée : `OR EXISTS (projects p WHERE p.owner_id = $1 AND p.id =
  d.project_id)`. Le propriétaire voit TOUS les documents de ses projets,
  présents et à venir (cohérent avec D17/D26 : l'adhésion ouvre tous les
  documents, dans les deux sens).

### D30 — Assets périmètre PROJET : référence inter-documents (2026-12-24)

Exigence : « impossibilité de faire référence à un asset dans un autre
document ». Les images sont stockées par document mais le PARTAGE porte sur
le projet (D17) — le périmètre de résolution suit le projet.

- `listProjectAssets` : images du document OUVERT + documents frères du même
  projet (deux documents actifs, même `project_id` non null). Le listing
  `GET /api/documents/:id/assets` (session OU jeton — même garde) renvoie
  ces images triées par création, chaque item portant son `documentId`
  (contrat `AssetSummary`).
- Manifeste de rendu (`listAssetManifest` → payload RenderJob) : même
  périmètre — le worker n'a pas de réseau, tout doit tenir dans le payload ;
  une `asset:<id>` d'un document frère RÉSOUT (aperçu + PDF).
- PATCH/DELETE d'une image : le garde porte sur le PROJET — une image frère
  est renommable/supprimable depuis la route de n'importe quel document du
  même projet (404 sinon, comme le reste : confidentialité D16).
- L'arborescence affiche les images frères avec un marqueur discret « autre
  document » ; aucun changement de composant requis pour le listing (elle
  affiche ce que le server renvoie).
- Bug latent corrigé au passage : l'upload passait un uuid DB généré à
  `createAsset` différent de l'uuid du `storage_path` — la ligne et le
  fichier divergeaient (manifeste/`asset:<id>` pointaient vers un nom de
  fichier inexistant). L'id explicite == id du chemin est désormais imposé.

### D31 — Partage en DRAWER, pas en page (2026-12-24)

Exigence : « Ouvrir le partage dans un volet comme pour l'entête yaml et non
pas charger une page entière ».

- `ShareManagePage` refactorée : le corps devient `SharePanel({ projectId })`
  (source de vérité unique) ; la page `/share/:id` reste (lien PROFOND,
  conserve le comportement précédent) et le simple wrapper `<SharePanel>`.
- `ShareDrawer` : overlay fixed + `.nb-drawer` — MÊME pattern que
  `YamlHeaderPanel` (aucun reflow du layout verrouillé sur le viewport) ;
  fermeture par clic overlay ou bouton « Fermer ».
- Le bouton « Partager » de la page document ouvre le drawer (plus de
  navigation) ; le droit d'y accéder reste celui du server (`manage` ou
  propriétaire — le panel affiche « Accès en lecture seule » sinon).

### D32 — PDF automatique au passage sur l'aperçu fidèle (2026-12-24)

Exigence : « Le passage de l'aperçu rapide à fidèle doit charger
automatiquement le PDF ». L'exigence 2026-12-21 (« rendu manuel ») portait
sur le re-rendu APRÈS ÉDITION : elle est préservée.

- Effet `previewTab` (DocPage + GuestPage) : venue sur l'onglet fidèle sans
  `pdfUrl` et hors rendu en cours → `renderFaithful()` automatiquement, UNE
  fois par venue (ref `faithfulAutoLoaded` remis à false au retour sur
  l'onglet rapide). Un ÉCHEC ne boucle pas (pas de retry automatique).
- Le bouton « Relancer le rendu PDF » reste le déclencheur de
  RAFRAÎCHISSEMENT (recompiler le contenu courant) ; `pdfStale` signale
  l'obsolescence comme avant.

### D33 — Actualisation périodique REST de l'arborescence (2026-12-24)

Bug : « la création d'un nouveau document dans un projet partagé ne
s'actualise pas pour tout le monde, de même pour les images ». Les listes
de l'arborescence (documents + images) n'étaient re-fetchées qu'au montage
ou à la navigation : les créations D'AUTRES utilisateurs n'apparaissaient
jamais sans action manuelle.

- `TreeSidebar` : re-périodique REST (`TREE_POLL_MS` = 10 s) des deux
  listings (`listDocuments` filtré projet, `listDocumentAssets`) — même
  pattern que le statut de rendu (`useRender`) : AUCUNE dépendance
  nouvelle, aucun canal push. Polling SUSPENDU onglet caché
  (`document.hidden`).
- `GuestPage` : re-polling de `GET /api/s/{token}` (la liste des documents
  de l'invité vient de la résolution, D17). Le document OUVERT n'est jamais
  réinitialisé par un poll (choisi à la première résolution, conservé tant
  qu'il existe) ; la résolution n'est remplacée QUE si son contenu change
  (comparaison projectId/nom/rôle/documents) — sinon l'effet provider WS
  la détruirait et la recréerait à chaque poll.
- Erreur sur un poll : la dernière résolution/liste connue est conservée
  (pas d'écran d'erreur éphémère) ; seule la charge INITIALE échouée affiche
  l'erreur.
- Alternative écartée : push via le WS Hocuspocus (un canal « tree » par
  connexion) — plus de code serveur (hook store + diffusion), et le contenu
  déjà synchronisé ne suffit pas : il faut la liste des DOCUMENTS, hors
  portée du document ouvert. Le polling 10 s reste invisible en usage.

### D34 — Filtrage des diagnostics LT tombant sur du code vidé (2026-12-24)

Exigence : « LanguageTool essaie de corriger du code, il ne faut pas ».
Constat : l'exclusion D22 (vidage du code/inline/images avant l'envoi à
LT) fonctionnait — le CONTENU du code n'était jamais vérifié — mais les
règles de style de LT (« espace répétée »…) se déclenchaient sur les
lignes vidées en espaces : squiggles parasites sur les clôtures de blocs
de code (vérifié en e2e : `.cm-lintRange` sur ``` autour du bloc).

- `strippedRanges(state)` : régions fusionnées (code clôturé/indenté,
  inline, images) en coordonnées du document ORIGINAL — extraites de
  `stripForSpellcheck` (qui les réutilise) pour éviter une double
  itération de l'arbre lezer avec des logiques divergentes.
- `isBlankedMatch(stripped, ranges, from, to)` : un match est ÉCARTÉ si
  il intersecte une région vidée ET que le texte fourni à LT (vidé) ne
  contient rien de visible sur [from, to). Un match de prose (même
  « espace répétée ») ne croise aucune exclusion → conservé ; un match
  mêlé prose + vidé → conservé (contient du visible).
- `spellcheckLinter` : les matches sont filtrés via `isBlankedMatch`
  avant `toDiagnostics` — aucune modification des offsets (le vidage
  préserve la longueur, D22).
- Alternative écartée : désactiver les règles de style de LT
  (`enabledOnly`/`disabledCategories`) — briderait TOUTE la vérification
  de la prose (majuscules, ponctuation…) pour un bruit cantonné aux
  lignes vidées ; le filtrage chirurgical ne touche que ce bruit.

### D35 — Mathématiques TeX exclues de la vérification orthographique (2026-12-24)

Exigence : « pas de linter dans les codes de math également » —
`$$\n\int_{0}^{\infty}…\n$$ et $E = mc^2$` était signalé par LT.
Constat : lezer-markdown ne possède AUCUN nœud math (les `$` restent du
texte brut dans un paragraphe — arbre vérifié), donc la même mécanique
que les images : REGEX dans `strippedRanges`, vidage en espaces avant
l'envoi à LT (D22), filtrage des matches sur du vidé (D34).

Règles `MATH_RE`, calées sur pandoc 3.14 (`tex_math_dollars`, activé par
défaut — chaque cas vérifié contre `pandoc -f markdown -t native`) :
- display `$$…$$` : contenu quelconque, multi-lignes (« a $$ b $$ c »,
  « $$\nx\n$$ » et « $$x$$ y » sont du math display pour pandoc) ;
- inline `$…$` : non-espace à droite de l'ouverture ; clôture avec
  non-espace à gauche ET suivi d'aucun chiffre (règle devise :
  « $50 et $60 », « x$50y$60z » ne sont PAS du math) ; saut de ligne
  simple toléré (`$x\nb$c` = math) mais ligne vide bloquée
  (`(?!\n\n)` — « a $x\n\nb$ » n'est pas du math) ; `\$` échappé
  n'ouvre pas.
- Les régions math sont fusionnées avec celles de D22 (une image ou un
  `$` dans un bloc code ne double pas les plages).
- Alternative écartée : étendre le parseur (extension lezer math) —
  utile seulement pour la coloration ; le vidage regex suffit au linter
  et reste cohérent avec le traitement des images.

### D36 — Lignes de marqueur des divs pandoc `:::` exclues de la vérification (2026-12-24)

Exigence : « les blocks `::: xxxx` / `:::` sont aussi soulignés alors
qu'il ne devrait pas, le texte à l'intérieur lui doit subir la correction
orthographique ». Constat e2e : les `::` des marqueurs déclenchaient la
règle française de LT « les deux-points sont précédés d'une espace
insécable » → squiggles sur les lignes `::: note` et `:::` ; le contenu
du div, lui, était déjà et doit rester vérifié (`bonjoure` signalé).

Constat : lezer-markdown n'a AUCUN nœud div (arbre vérifié : `::: note`
et la clôture restent des Paragraphs) → même mécanique que D22/D35 :
regex par ligne `DIV_FENCE_RE` = `^ {0,3}:::+[^\n]*` (3+ deux-points en
début de ligne, jusqu'à 3 espaces d'indentation CommonMark, classe ou
attributs après les colons inclus). SEULES les lignes de marqueur sont
vidées en espaces ; le CONTENU du div continue d'être fourni à LT.
`:::: danger` (4+ colons) et ` ::: note` indenté sont couverts ; un `:::`
en milieu de ligne n'est pas un marqueur. Les régions sont fusionnées
avec celles de D22/D35 (un `:::` dans un bloc code ne double pas les
plages). Alternative écartée : vider le div ENTIER (ouverture à clôture)
— avalerait la prose à corriger, contrairement à l'exigence.

### D37 — Ligne de séparation des tableaux pipe exclue de la vérification (2026-12-24)

Exigence : « il y a du soulignage qui est normal dans la structure d'un
tableau ». Sonde e2e sur la table de la capture (`| Outil | Usage |
Licence | Note |` / `|:---|:---|:---|---:|` / 3 lignes de cellules) :
matches LT = « |: » ×3 et « -: » ×1 sur la LIGNE DE SÉPARATION (règle
française « les deux-points sont précédés d'une espace insécable ») plus
Nmap/NPSL/Ghidra (mots inconnus, CONTENU — légitimes et conservés).
Constat : lezer-markdown n'a pas de nœud table pipe → regex par ligne
`DELIM_ROW_RE` = ligne composée uniquement de pipes, tirets et
deux-points d'alignement (`|:---|---:|`, `:---:`, `| --- |`), avec au
plus un pipe de bordage ; une ligne de tirets pure (titre setext `---`)
matche aussi — inertes pour LT, vidage sans danger ; une liste `- item`
ne matche pas (texte après le tiret). SEULE la ligne de séparation est
vidée en espaces : en-têtes, cellules et caption (`: Exemple…`) restent
fournis à LT, conformément à l'exigence « le contenu doit subir la
correction ». Régions fusionnées avec D22/D35/D36. Alternative écartée :
vider le tableau entier — avalerait les cellules à corriger.
