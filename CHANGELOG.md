# Changelog

Toutes les versions notables de ce projet sont consignées ici.

## 1.1.7 — 2026-12-24

- **La structure des tableaux n'est plus soulignée** — la ligne de
  séparation des tableaux pipe (`|:---|:---|---:|`) n'est plus fournie à
  LanguageTool ; en-têtes, cellules et légende restent vérifiés (D37).

## 1.1.6 — 2026-12-24

- **Les marqueurs des divs pandoc (`::: note`, `:::`) ne sont plus
  soulignés** par LanguageTool — seules les lignes de marqueur sont
  exclues ; le texte à l'intérieur du div continue de subir la correction
  orthographique (D36).

## 1.1.5 — 2026-12-24

- **LanguageTool n'examine plus les mathématiques** — les formules TeX
  (`$E = mc^2$` en ligne, `$$…$$` en display multi-lignes) sont vidées
  avant l'envoi à LT, comme le code et les images (D22). Règles calées
  sur pandoc : la devise (« $50 et $60 ») n'est pas prise pour du math ;
  la prose fautive autour des formules reste signalée.

## 1.1.4 — 2026-12-24

- **LanguageTool ne signale plus le code** — les blocs de code, le code
  inline et les images étaient déjà vidés avant l'envoi à LT (D22), mais
  les règles de style de LT (« espace répétée »…) se déclenchaient sur
  ces lignes vidées en espaces : squiggles parasites sur les clôtures.
  Les diagnostics qui ne retombent que sur du texte vidé sont désormais
  écartés — la prose fautive reste signalée.

## 1.1.3 — 2026-12-24

- **Version et dépôt GitHub affichés discrètement** — un tampon atténué
  (`v<version>`, pleine opacité au survol) avec lien vers le dépôt GitHub
  apparaît dans la barre supérieure de toutes les pages (AppShell) et dans
  le bandeau invité. La version est lue depuis `package.json` au build.

## 1.1.2 — 2026-12-24

- **Collaboration : le propriétaire du projet accède aux documents créés par
  ses membres** — l'authentification WebSocket ne vérifiait que l'adhésion
  (`project_members`) : le propriétaire (jamais « membre » de son propre
  projet, D26) était rejeté en 4403 sur un document créé par un membre,
  alors que REST accorde déjà le rôle effectif (D28). La connexion WS
  résout désormais le rôle EFFECTIF du projet (`resolveProjectRole`) —
  décision D26/D28, contrat `websocket-protocol.md` §3 mis à jour.
- **Arborescence actualisée en continu** — les documents créés par d'autres
  membres (et les images téléversées) apparaissent désormais chez tout le
  monde sans navigation ni rechargement : re-périodique REST (10 s, onglet
  caché suspendu) des listings « Documents » et « Images », y compris pour
  l'invité (re-polling de la résolution du lien) — décision D33.

## 1.1.1 — 2026-12-24

- **Correction OIDC : `code_verifier` transmis au endpoint de token** — le
  callback échangeait le code SANS verifier PKCE (vérification S256 en échec
  côté provider) ; il l'envoie désormais dans le corps de l'échange, et
  n'envoie `client_secret` que s'il est défini (clients publics).
- **Droit d'édition effectif (`myRole`)** — un membre « write »/« manage »
  d'un projet partagé voyait les documents en lecture seule : le front
  comparait `ownerId` seul. `GET /api/documents/:id` expose désormais le rôle
  effectif (owner implicite ou rôle membre — décisions D27/D28).
- **Visibilité propriétaire** — un document créé par un membre dans le projet
  du propriétaire lui apparaît désormais (il n'est pas « membre » de son
  propre projet) — décision D29.
- **Images référencées entre documents** — les assets sont au périmètre
  PROJET : le listing et le manifeste de rendu incluent les images des
  documents frères (référençables via `asset:<id>`, aperçu + PDF), et
  renommage/suppression d'une image frère est autorisé — décision D30.
  Correction latente : l'uuid de la ligne d'asset égale désormais celui du
  chemin de stockage.
- **Partage en volet (drawer)** — « Partager » ouvre un panneau latéral (même
  pattern que l'entête YAML) au lieu de charger une page ; le lien profond
  `/share/:id` est conservé — décision D31.
- **PDF automatique sur l'aperçu fidèle** — le passage rapide → fidèle lance
  la compilation PDF sans clic ; « Relancer le rendu PDF » ne sert qu'au
  rafraîchissement — décision D32.

## 1.1.0 — 2026-12-22

- **Instance auto-administrée : /launchpad, panneau admin, inscription** —
  décision D24 : au premier lancement (instance vide), `/launchpad` guide la
  création du premier compte qui devient ADMINISTRATEUR ; ensuite l'entrée
  est un simple carrefour (dashboard ou connexion). Un panneau `/admin`
  (lien dans la topbar) gère les comptes : liste, (ré)initialisation de mot
  de passe, suppression en cascade. L'inscription est désactivable
  (`PATCH /api/admin/settings`, table `settings`) — sauf instance vide.
- **SSO OIDC (auth code + PKCE) configuré par variables d'environnement** —
  décision D25 : client OIDC maison (node:crypto, RS256 uniquement), bloc
  « Se connecter avec SSO » sur la page de connexion. Une connexion réussie
  provisionne le compte (création, ou rattachement si l'email correspond à
  un compte existant — les deux connexions coexistent). Configuration :
  `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (voir
  `.env.example`) ; l'API n'expose que l'état.
- **Partage de projets entre utilisateurs inscrits (membres)** — décision
  D26 : la page Partages gère les MEMBRES (ajout par email, rôles read /
  write / manage, transfert de propriété au dashboard, bouton Quitter). Une
  section « Partagés avec moi » s'affiche au tableau de bord. L'adhésion
  ouvre tous les documents du projet, y compris en collaboration temps réel.
  L'ajout de membre suggère les comptes correspondants dès 3 lettres
  (`GET /api/users/search`, 10 résultats max) : cliquer une suggestion
  remplit l'email ; la saisie libre reste possible.
- **Légendes pour les blocs de code** — décision D23 : l'attribut pandoc
  `caption="…"` (```` ```{caption="Ma légende" .lang} ````) produit une
  légende « Listing N. … » — bandeau titré numéroté du codebox en PDF
  (compteur `tplcode`), `figure`/`figcaption` numérotée en HTML (CSS
  `nbcode`). Repli tango figé dans les templates quand tous les blocs de
  code sont légendés (sinon `highlighting-macros` vide → compilation KO).
- **LanguageTool : blocs de code et images non fournis** — décision D22 :
  blocs de code (clôturés et indentés), code inline et images (inline,
  référence, `<img>` HTML) sont vidés en espaces avant l'envoi au proxy
  d'orthographe (sauts de ligne préservés, offsets inchangés — aucun
  remapping des diagnostics). Plus de squiggles sur du code ; un document
  entièrement composé de code ne déclenche plus d'appel.
- **Rendu PDF : artefacts de numérotation corrigés** — décision D21 :
  « 1.31.45 tablenone » au-dessus des tableaux (rendu fidèle et PDF — un
  seul pipeline) : `safety.lua` ne scrubbe plus les commandes de
  définition de macros (`\def`, `\renewcommand`, `\newcommand`, `\let`)
  dans les blocs bruts — sous `markdown-raw_tex-raw_attribute` ces blocs
  sont tous émis par les filtres amont (mécanique des tableaux), pas par
  l'utilisateur ; elles restent filtrées dans les nœuds `Math`. Contrat
  §6 amendé. Même famille : l'entête courante n'affiche plus le « 0 »
  parasite (« 0 Document ») quand la numérotation est désactivée — le
  numéro de section ne figure dans l'entête que si elle est active.
- **Double-clic → curseur dans la source** — décision D20 : un double-clic sur
  un élément des aperçus RAPIDE et FIDÈLE place le curseur de l'éditeur
  exactement à la position correspondante dans le code Markdown (mapping
  texte normalisé côté client, désambiguïsation par le bloc + le mot
  sélectionné). L'aperçu fidèle reçoit une couche de texte invisible par
  page (test de clic + sélection native). Un double-clic sur un lien n'ouvre
  plus deux onglets.
- **Orthographe LanguageTool (air-gap)** — décision D19 : service compose
  `languagetool` (image épinglée par digest, réseau interne `spellcheck` sans
  sortie Internet), proxy serveur `POST /api/spellcheck` (+ variante invité)
  avec dégradation gracieuse (`available: false` si LT est absent — l'édition
  continue), squiggles + suggestions de remplacement dans l'éditeur
  (langue = champ YAML `lang`, défaut français), sonde `spellcheck` dans
  `/api/health`, procédure `docker save`/`load` documentée (README « Mode
  air-gap »).
- **Démarrage à vide** — décision D18 : un compte neuf commence SANS projet
  « Mes documents » pré-créé (état vide conçu au tableau de bord) ; le projet
  par défaut n'est créé à la demande que par la création d'un document sans
  `projectId`.
- **Éditeur** : alignement des numéros de ligne avec les lignes de texte
  (hauteur de ligne du gutter calée sur celle du contenu, thèmes clair et
  sombre) et curseur de taille constante sur les lignes vides (ZWSP en
  pseudo-élément — toutes les mesures de moteur confondues).
- **Aperçu rapide** : le filet sous les tableaux (booktabs) ne s'étale plus
  sur toute la largeur de la page — il suit la largeur naturelle du tableau
  (`display: table`, `width: auto`, `max-width: 100%`).
- **Aperçu fidèle** : rendu PDF MANUEL — plus de compilation automatique après
  2 s d'inactivité ; bouton « Relancer le rendu PDF » + signal discret
  « contenu modifié depuis le dernier rendu » quand le PDF affiché est
  obsolète (page document et page invité).
- **Panneau « En-tête YAML », groupe Avancé** : champs du journal des
  modifications — ajout/suppression d'entrées (version, date, auteur,
  modifications), sérialisées en liste YAML `changelog` consommée par le
  template PDF ; sous-clés forcément quotées (`1.10`, dates non altérées par
  pandoc).

## V1.0.0 — 2026-12-20

Première version stable. Notebook : éditeur de documents Markdown
collaboratif, auto-hébergeable.

### Fonctionnalités

- **Comptes et sessions** : inscription/connexion, sessions opaques
  hachées en base, CSRF (double-submit), rate-limit global.
- **Édition temps réel** : CodeMirror 6 + Yjs 13 + Hocuspocus 4
  (attaché à Fastify), curseurs distants, mode lecture seule natif.
- **Partage par lien** : capacité lecture ou écriture, révocable à chaud,
  expiration optionnelle ; invités sans compte, jetons hachés (≥128 bits).
- **Arborescence latérale** : documents (navigation, renommage en ligne,
  suppression douce à la corbeille avec redirection D17) ; images
  (insertion au curseur, copie du markdown, renommage, suppression).
- **Aperçus** : rapide (HTML < 300 ms, « papier blanc » dans les deux
  thèmes, clics sur liens gardés : nouvel onglet / défilement d'ancre) et
  fidèle (PDF via PDF.js) ; **export PDF** stylé par un `.sty` (pandoc +
  Lua + XeLaTeX dans un worker isolé sans réseau ni secrets).
- **En-tête éditeur** : barre d'outils homogène (boutons fantômes,
  filets de séparation, export PDF seule action primaire).
- **Auto-hébergement** : Docker Compose (PostgreSQL 18, Redis 8 + BullMQ 6,
  server, worker) + Caddy 2.11.9 (TLS auto-signé ou ACME).

### Sécurité (audit Phase 4, `security/REPORT-phase4.md`)

12 exigences vérifiées ; les quatre dettes de la V1 sont soldées
(détails et preuves : `security/REPORT-phase4.md` § 4) :

- **F2** : rôle applicatif `notebook` NOSUPERUSER (bootstrap `postgres`
  distinct, PG16+ l'impose) — le rôle reste propriétaire de sa base, donc
  les migrations fonctionnent ;
- **F4** : `safety.lua` handler `Link` renvoie l'élément — les href
  `javascript:` des liens sont réécrits en `#` dans le HTML rendu ;
- **F10** : `maxPayload` 2 Mio sur le WebSocket `/collab` — le tampon ws
  est borné avant assemblage de la frame ;
- **F13** : conteneur `server` borné (1 CPU, 1 Go, 512 pids),
  `cap_drop ALL`, `no-new-privileges`, racine en lecture seule.

### Qualité

- Tests : server 64 · web 127 · e2e Playwright 31 — verts à la release.
- Décisions d'architecture : `docs/decisions.md` (D1–D17).