# Rapport d'audit sécurité Phase 4 (SECURITE)

- **Date** : 2026-12-15
- **Révision auditée** : `8d8e190` (arbre de travail propre au démarrage de l'audit)
- **Périmètre** : `worker/`, `server/`, `web/`, `infra/`, `contracts/`, pile compose complète en exécution
- **Méthode** : revue statique du code, tests offensifs sur pile vivante (podman, ports 18080/18443/15432/16379 via `.env` local non commité), inspections conteneurs et base, suites de tests complètes (85 tests), sonde navigateur (Playwright)
- **Rôle** : l'agent SECURITE constate uniquement. Aucun code applicatif modifié. Les correctifs relèvent des agents concernés, puis contre-vérification.

---

## 1. Verdict global

**Verdict global : FAVORABLE, avec réserves.** Aucune faille critique, aucune faille haute.
Le critère de fini de `security/README.md` (« aucune faille critique ou haute ouverte ») est **satisfait**.

| Sévérité | Nombre |
|---|---|
| critique | 0 |
| haute | 0 |
| moyenne | 2 (F1, F2) |
| basse | 12 (F3 à F14) |

Sur les 12 exigences du brief : **9 VERIFIÉES**, **3 CONSTAT** (accès aux données : moyenne ; surface HTTP : moyenne sur un défaut fonctionnel ; fuites dans les journaux : basse). Détail en section 3.

Aucune décision existante (D1 à D12, contrats) n'est rejugée : chaque décision a été vérifiée dans son application réelle (section 4).

---

## 2. Constats classés par gravité

### Critique : aucune

### Haute : aucune

### Moyenne

#### F1. `GET /` répond 403 : la porte d'entrée de la SPA n'est jamais servie

- **Emplacement** : `server/src/app.ts:115` (`index: false`) combiné à la route joker `/*` de `@fastify/static`. Chaîne de preuve : `node_modules/@fastify/static/index.js`, `case 'error'` (lignes 458-539) : avec `options.index` falsy et une erreur qui n'est pas `ENOENT`, le plugin ne bascule pas en notFound et transmet tel quel le 403 émis par `pillarjs/send` (répertoire avec barre oblique finale, fichier d'index absent).
- **Preuve** (pile vivante) :

  ```text
  $ curl -si http://localhost:18080/ | head -1
  HTTP/1.1 403 Forbidden
  $ curl -s http://localhost:18080/
  {"error":{"code":"forbidden","message":"Forbidden"}}
  # comparaison :
  /index.html   -> 200 (SPA)
  /dashboard    -> 200 (SPA, via notFoundHandler app.ts:150-167)
  /foo, /x/y/   -> 200 (SPA)
  /assets/      -> 403 (même mécanisme)
  ```

- **Analyse** : le commentaire `app.ts:115` annonce « le repli SPA (notFoundHandler) sert index.html », mais `/` n'atteint jamais le `notFoundHandler` : la route joker `/*` du plugin statique intercepte `/`, résout un répertoire, et `@fastify/send` renvoie 403 au lieu de laisser passer la requête vers le repli. Tous les autres chemins inconnus passent le repli et reçoivent `index.html` (200).
- **Impact** : fonctionnel, pas de faille exploitable (aucune surface ajoutée, les en-têtes de sécurité sont bien présents sur le 403). Tout utilisateur tapant le domaine nu reçoit un JSON 403 au lieu de l'application. Les tests E2E naviguent via `/dashboard` et `/s/<token>`, d'où le passage sous le radar.
- **Correctif** : `index: ["index.html"]` dans les options de `fastifyStatic`, ou une route explicite `GET /` servant `index.html`. Revérifier `/` → 200 `text/html`.

#### F2. Le rôle Postgres `notebook` est SUPERUSER

- **Preuve** :

  ```text
  $ psql -U notebook -d notebook -c "SELECT rolname, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'notebook';"
   rolname  | rolsuper | rolcreaterole | rolcreatedb
  ----------+----------+---------------+-------------
   notebook | t        | t             | t
  ```

  Aucune instruction `CREATE ROLE` ni `GRANT` nulle part dans le dépôt (`grep -rn "CREATE ROLE\|GRANT " --include=*.sql --include=*.ts` vide). `db/001_init.sql` crée le schéma en tant que `notebook`.
- **Impact** : le sous-critère « droits de l'utilisateur DB » de l'exigence 7 n'est pas appliqué. Le processus serveur dispose de tous les droits du cluster : `CREATE ROLE`, lecture de toutes les bases, contournement futur de toute RLS introduite. En l'état le risque est contenu (tout le SQL est paramétré, aucune injection connue), mais le principe du moindre privilège n'est pas réalisé.
- **Correctif** : rôle applicatif dédié (CONNECT, TEMP ; GRANT sur les tables/séquences du schéma ; pas de rolsuper), migrations exécutées par un rôle propriétaire distinct. À faire avant la production.

### Basse

#### F3. Les messages d'erreur Postgres fuient vers le client

- **Emplacement** : `server/src/lib/errors.ts:60-66`. `clientMessage` ne renvoie « Erreur interne » que si `error.statusCode >= 500` ; les erreurs `pg` (par exemple `22P02`) portent un `code` mais pas de `statusCode`, donc leur message brut est renvoyé tel quel, y compris un fragment d'entrée utilisateur.
- **Preuve** (pile vivante) :

  ```text
  $ curl -s -b alice.jar "http://localhost:18080/api/documents?cursor=<base64 valide, id=zzz>"
  {"error":{"code":"internal","message":"invalid input syntax for type uuid: \"zzz\""}}   -> 500

  $ curl -s -b alice.jar ".../api/documents/<id>/renders/..%2f..%2fpackage.json/result"
  {"error":{"code":"internal","message":"invalid input syntax for type uuid: \"../../package.json\""}}   -> 500
  ```

  Chemins concernés : `decodeCursor` (`db/queries/documents.ts:89-99`) valide la forme JSON mais pas l'uuid, puis le cast `::uuid` (`:67`) échoue ; `findRenderJobById` (`db/queries/renderJobs.ts:64-70`) transmet l'identifiant de tâche sans validation (`routes/render.ts:72,82`).
- **Impact** : fuite d'information interne (types SQL, fragments d'entrée). Pas de XSS : la réponse est `application/json` et le message est rendu comme texte par le client.
- **Correctif** : mapper les erreurs `pg` connues (`22P02` → 400, `23505` → 409) ou renvoyer « Erreur interne » pour toute erreur sans `statusCode`.

#### F4. `safety.lua` : le handler `Link` est inefficace, les href `javascript:` survivent dans le HTML rendu

- **Emplacement** : `worker/filters/safety.lua:116-121`. Le handler modifie `el.target` puis fait `return nil`. Sous pandoc 3.14, la modification en place n'est conservée que si le filtre **retourne l'élément** ; `return nil` la jette. Le handler `Math` (`:99-106`), qui lui fait `return el`, fonctionne, ce qui explique que la suite de tests passe.
- **Preuve** (pandoc 3.14, hôte et conteneur worker, même résultat) :

  ```text
  $ printf '[a](javascript:alert(3))\n' > t.md
  # avec « return el » :
  $ pandoc --sandbox --from=markdown-raw_tex-raw_attribute --lua-filter=dbg3.lua -t html t.md
  <p><a href="#">a</a></p>
  # avec « return nil » (code actuel) :
  <p><a href="javascript:alert(3)">a</a></p>
  ```

  Rendu réel sur la pile : la tâche `66ca888b` produit bien `<a href="javascript:alert(3)">a</a>` dans le résultat HTML.
- **Pourquoi les tests ne voient pas** : `worker/fixtures/reference.md:82` ne teste `\href{javascript:...}` que dans un nœud MATH (`$\href{javascript:alert(1)}{cliquez ici}$`), traité par le handler `Math` (qui retourne l'élément). `worker/test/render.test.ts:264-266` passe donc.
- **Neutralisation actuelle (deux couches, vérifiées)** :
  1. Aperçu rapide : iframe `sandbox=""` + CSP injectée (`web/src/preview/QuickPreview.tsx:17,25`) : pas de scripting, href `javascript:` inerte.
  2. Navigation top-level directe sur l'URL de résultat : la CSP de Caddy (`script-src 'self'`, `infra/Caddyfile:43`) bloque la navigation `javascript:`. Test Playwright sur le rendu réel : clic sur l'ancre → **0 boîte de dialogue**.
- **Impact** : vecteur XSS latent. Le but annoncé du filtre (« les URLs `javascript:` des liens sont neutralisées », commentaire `safety.lua:13-14`) n'est pas atteint ; la sécurité repose entièrement sur les couches aval. Tout contexte futur affichant ce HTML sans sandbox ni CSP (visualiseur externe, export) réactiverait le vecteur.
- **Correctif** : `return el` dans le handler `Link` ; ajouter un lien markdown `[a](javascript:…)` aux fixtures et un test dédié.

#### F5. Jetons porteurs dans les journaux d'accès

- **Preuve** : le journal pino du serveur enregistre l'URL complète ; les chemins REST `/api/s/<token>` apparaissent tels quels (19 occurrences dans les journaux de la pile d'audit). Le jeton de partage est une preuve porteur de 256 bits (`server/src/lib/ids.ts:35`). Côté Caddy : **aucun journal d'accès émis** (vérifié : 28 lignes avant et après 10 requêtes, Caddy v2.11.9, `caddy adapt` ne montre aucune configuration `logs`), donc le jeton passé en query `?token=` (`web/src/collab/provider.ts:6-8,32`) ne contribue pas aux journaux Caddy en l'état.
- **Impact** : toute personne lisant les journaux du serveur peut rejouer un lien de partage tant qu'il n'est pas révoqué.
- **Correctif** : masquage du segment `/api/s/<token>` via l'option `redact` de pino, ou acceptation explicite (journaux = environnement de confiance).

#### F6. `CSRF_SECRET` par défaut non rejeté en production

- **Emplacement** : `server/src/config.ts:28` (défaut `change-me-csrf-secret-32-bytes-min`) et `docker-compose.yml:71` (même défaut). Aucune vérification au démarrage en `NODE_ENV=production`.
- **Impact** : clé HMAC predictable si la variable n'est pas définie. Contrôle compensant : le cookie `_csrf` est `SameSite=Lax` (`app.ts:72`), donc un POST inter-sites n'achemine pas le cookie → 403 « Missing csrf secret » observé en sonde. Le jeton HMAC est ici une défense en profondeur, pas la seule barrière.
- **Correctif** : rejeter le placeholder (et toute valeur trop courte) au démarrage quand `NODE_ENV=production`.

#### F7. Énumération d'utilisateurs par mesure de temps au login

- **Emplacement** : `server/src/routes/auth.ts:67-70` : utilisateur inconnu → 401 immédiat sans vérification Argon2 ; utilisateur connu → vérification Argon2id (64 Mio, t3, p4) mesurablement plus lente.
- **Impact** : faible (l'énumération d'emails est de toute façon possible par inscription : `auth.ts:54-56`Conflict sur email existing).
- **Correctif** : vérification factice (hash de démon) quand l'utilisateur est absent, pour uniformiser le temps de réponse.

#### F8. Jokers ILIKE non échappés

- **Emplacement** : `server/src/db/queries/documents.ts:59-61` : la recherche `q` est enveloppée dans `%…%` sans échapper `%` et `_`.
- **Impact** : `q=%` matche tout ; surtout une question de performance et de sémantique, pas d'injection (requête paramétrée).
- **Correctif** : échapper `%`, `_` et `\` avant l'enveloppement.

#### F9. allowList du rate-limit trop large

- **Emplacement** : `server/src/app.ts:90-92`. Deux exemptions (commits `25bcbb5` pour `/assets/` et `d29bb4b` pour le polling de statut D7, justifiées en commentaire `:81-89`) :
  1. `request.url.startsWith("/assets/")` : tout sous-chemise `/assets/` est exempté (ressources hachées, `maxAge` 30 jours : risque faible) ;
  2. la regex `/\/renders\/[^/]+\/?$/` exempt **toute requête GET se terminant par `/renders/<x>`**, y compris un identifiant inconnu (404) ou malformé (500, voir F3).
- **Preuve** : 125 appels à `/api/health` → 5 × 429 avec corps JSON `rate_limited` et indice de reprise ; en revanche un GET `…/renders/n'importe` ne consomme jamais de quota.
- **Impact** : un attaquant peut marteler des 404/500 sur `…/renders/<x>` sans quota (deux requêtes SQL par appel : `requireDocument` + `findRenderJobById`).
- **Correctif** : restreindre la regex à la forme d'identifiant connue (uuid) ou isoler le polling de statut sur un chemin dédié.

#### F10. WebSocket : pas de `maxPayload` (tampon ws par défaut ~100 Mio)

- **Preuve** : `grep -rn "maxPayload"` vide dans `server/src`, dans `@hocuspocus/server` et dans l'adaptateur crossws (qui crée le `WebSocketServer` sans cette option). Les bornes du contrat (§6) sont bien posées côté Hocuspocus (`hocuspocus.ts:232-240` : file 2 Mio / 500 messages, timeout 30 s, 4 documents en attente) et la vérification « message > 1 Mio → 4411 » existe (`:316-323`), mais **après** que `ws` a tamponné la frame entière (jusqu'à ~100 Mio par défaut).
- **Impact** : pression mémoire par connexion, bornée mais réelle (~100 Mio × connexions concurrentes), aggravée par l'absence de limite mémoire du conteneur serveur (F13).
- **Correctif** : passer `maxPayload` (1 Mio + marge) aux options du serveur `ws` via crossws.

#### F11. Révoquer le partage le plus récent coupe un utilisateur pourvu d'un partage plus ancien

- **Emplacement** : `server/src/collab/hocuspocus.ts:325-333` : `beforeHandleMessage` ne vérifie que `context.shareId`. Un utilisateur authentifié par cookie dont la connexion a été établie via le partage B (le plus récent), révoqué B, est déconnecté en 4410 même si un partage A plus ancien et toujours actif sur le même document existe.
- **Impact** : cas limite (connexion établie par un lien révoqué alors qu'un autre lien actif existe). Le reste du mécanisme de révocation à chaud est conforme au contrat (voir exigence 9).
- **Correctif** : avant fermeture 4410, réévaluer les autres partages actifs de l'utilisateur sur ce document.

#### F12. db et redis exposés sur l'hôte avec mots de passe par défaut ou absents

- **Emplacement** : `docker-compose.yml:163-164` (`${POSTGRES_PORT:-5432}:5432`) et `:186-187` (`${REDIS_PORT:-6379}:6379`) ; `POSTGRES_PASSWORD` par défaut `change-me-db-password` (`:69`) ; Redis sans mot de passe (`:70`, `:126`).
- **Impact** : sur un hôte joignable, la base et le cache sont exposés avec un mot de passe connu ; Redis sans authentification autorise lecture/écriture de toutes les clés (y compris la publication `share:revoked`). Hypothèse dev assumée en phase 2 (les ports d'audit 15432/16379 le confirment), mais à refermer avant production.
- **Correctif** : production : mots de passe forts + pare-feu, ou suppression de l'exposition hôte (réseau backend seul).

#### F13. Le conteneur serveur n'a aucune limite de ressources

- **Preuve** (`podman inspect` sur pile vivante) :

  ```text
  server : Memory=0  NanoCpus=0  PidsLimit=2048 (défaut podman)  cap_drop=[]  security_opt=[]
  worker : Memory=2G NanoCpus=2  PidsLimit=256  cap_drop=[ALL]  security_opt=[no-new-privileges]
           ReadonlyRootfs=true  réseau render internal=true  user=notebook (uid 10001)
  ```

- **Impact** : le seul processus exposé à Internet n'a pas de plafond cgroup (mémoire, CPU, capabilities). Contrôles compensants : `bodyLimit` 3 Mio (`app.ts:58`), multipart 5 Mio (`:100-108`), limites de documents et de markdown (`routes/documents.ts:31-32`). Combiné à F10, c'est la seule surface mémoire non bornée par conteneur.
- **Correctif** : aligner le service `server` sur le worker : `deploy.resources.limits`, `cap_drop: ALL`, `no-new-privileges`, `read_only` + tmpfs.

#### F14. CI jamais exécutée ; actions GitHub épinglées par tag

- **Preuve** : `infra/ci/pipeline.yml` relu intégralement. Évaluation statique (critère du brief) : aucun `eval` de contenu du dépôt dans les étapes (les étapes sont typecheck, tests, build d'images, compose, curl) ; images de services épinglées par digest (`:27`, `:37`) ; `npm ci` (`:51`). En revanche `actions/checkout@v4` et `actions/setup-node@v4` sont référencés par tag majeur, pas par SHA/digest. Dette connue depuis la phase 3 : la pipeline n'a jamais été exécutée, le job smoke n'est donc pas vérifié en réel.
- **Correctif** : exécuter la pipeline une fois ; épingler les actions par SHA de commit.

---

## 3. Vérification des 12 exigences

| # | Exigence | Verdict | Sévérité | Constats |
|---|---|---|---|---|
| 1 | Contenu hostile (invités, sanitization, CSP) | VERIFIÉ | basse (obs.) | F4 (latent, neutralisé) |
| 2 | Isolation du worker | VERIFIÉ | | |
| 3 | Drapeaux de durcissement LaTeX réellement passés | VERIFIÉ | | |
| 4 | Auth et sessions | VERIFIÉ | basse (obs.) | F7 |
| 5 | CSRF double-submit + exemption `/api/s/*` | VERIFIÉ | basse (obs.) | F6 |
| 6 | Rate-limit : allowList et 429 | VERIFIÉ | basse (obs.) | F9 |
| 7 | Accès aux données | CONSTAT | moyenne | F2 (non appliqué), F3, F8 |
| 8 | Surface HTTP | CONSTAT | moyenne | F1 (fonctionnel), F3 |
| 9 | WebSocket | VERIFIÉ | basse (obs.) | F10, F11 |
| 10 | Chaîne d'approvisionnement | VERIFIÉ | | note F14 |
| 11 | Fuites d'information dans les journaux | CONSTAT | basse | F5 |
| 12 | XSS résiduel | VERIFIÉ | basse (obs.) | F4 |

### Exigence 1 : contenu hostile, invités, sanitization, CSP : VERIFIÉ

- **Sanitization du rendu** : `worker/filters/safety.lua` (appliqué en dernier, ordre du contrat §6) supprime les nœuds HTML bruts (`RawBlock`/`RawInline` format html, `:75-96`), brosse les commandes TeX dangereuses (`DANGEROUS` `:18-37` : `\input`, `\write18`, `\openin`, `\openout`, `\catcode`, `\csname`, `\def`, `\let`, `\write`, `\include`, `\newcommand`, etc.), remplace les images non résolues depuis le manifeste par `[image bloquée]` (`:107-113`).
- **Test offensif réel** (document « doc audit », tâches `cf8fc802` HTML et `ddc40306` PDF) : markdown hostile contenant `\input{/etc/passwd}`, `\write18{touch /workspace/pwned}`, `\openin16=/etc/hostname`, image distante `evil.example.com`, `<script>`, `<iframe src="javascript:…">` :
  - `grep -c "root:x:"` sur le HTML rendu : **0** ; sur le PDF (`pdftotext`) : **0** → `/etc/passwd` ni lu ni fusionné ;
  - `/workspace/pwned` absent du tmpfs du worker → `\write18` inerté (double barrière : `-no-shell-escape` et filtre) ;
  - image distante remplacée par `[image bloquée]` ;
  - `<script>`/`<iframe>` : 0 occurrence dans le HTML rendu ;
  - href `javascript:` : survit au filtre (F4) mais bloqué par la CSP en top-level (test Playwright : 0 dialog) et inerte en iframe sandbox.
- **CSP** : `infra/Caddyfile:43`, vérifiée en direct sur `/` et `/api/health` (en-tête présent, `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'self'`).
- **Invités** : le jeton de partage est la preuve ; exemption CSRF assumée (`app.ts:127`), résolution par hash SHA-256 (`routes/guest.ts:41-42`, `SHARE_TOKEN_RE`).
- **Aperçu fidèle** : pdfjs sur canvas, pas d'iframe pour le PDF (`web/src/preview/FaithfulPreview.tsx`).

### Exigence 2 : isolation du worker : VERIFIÉ

- **uid 10001** : utilisateur `notebook` dans `infra/worker.Dockerfile:105` (`USER notebook`) ; `podman inspect` : `User=notebook`, résolu uid 10001.
- **Système de fichiers** : `ReadonlyRootfs=true` ; `/uploads` monté en lecture seule ; `/results` en écriture ; `/workspace` tmpfs 512 Mio (montages vérifiés via `mount` dans le conteneur).
- **Capabilities** : `cap_drop: ALL` + `no-new-privileges` (`docker-compose.yml:113-153`, vérifié en inspect).
- **Réseau** : réseau `render` en `internal: true` (`docker-compose.yml:199-206`, inspect `internal=true`) → aucune sortie Internet → le SSRF est impossible au niveau réseau, en plus de la neutralisation des URLs distantes (exigence 1).
- **Limites** : 2 CPU, 2 Gio, 256 processus (inspect ; compose `:145-148`).
- **Zombies et dérives** : hard-kill SIGKILL au-delà du timeout (`worker/src/render.ts:95-99`), garde de taille d'entrée (`:656-659`), signature `%PDF` vérifiée (`:716-718`), queues de sortie bornées à 64 Kio (`:71`).

### Exigence 3 : drapeaux LaTeX réellement passés : VERIFIÉ

- `XELATEX_ARGS = ["-interaction=nonstopmode", "-no-shell-escape"]` (`worker/src/render.ts:215`), passés effectivement à l'exécution (`:235`).
- `OPENIN_ANY=p` / `OPENOUT_ANY=p` (`:227-228`) + `texmf.cnf` durci. Réponse à la question du brief (« dépasser `openin_any=p` ? ») : oui, `p` autorise la lecture partout **en principe**, mais (1) `raw_tex` désactivé côté pandoc (`--from=markdown-raw_tex-raw_attribute`, `:530`) empêche les commandes TeX d'entrer dans l'AST depuis le markdown, (2) `safety.lua` balaie les nœuds bruts et Math, (3) la frontière effective d'écriture est la topologie des montages (racine en lecture seule, tmpfs). Test réel : `\input{/etc/passwd}` reste du texte littéral dans le PDF, aucun contenu de `/etc/passwd` (`pdftotext`, 0 occurrence de `root:x:`).
- `LATEX_MAX_PASSES` = 3 avec contrôle de stabilisation des références (`:702,712-714`) ; `sanitizeError` scrubbe les chemins absolus des messages d'erreur (`:418-425`).

### Exigence 4 : auth et sessions : VERIFIÉ

- **Argon2id** : `@node-rs/argon2` (`server/src/auth/password.ts:5`), paramètres 65536/3/4 par défaut (`config.ts:30-32`, repris en compose).
- **Jetons de session** : `crypto.randomBytes(32)` en base64url, soit 256 bits (`server/src/lib/ids.ts:30`), stockés hachés SHA-256 (`ids.ts:11-12,39-40`, utilisé par `auth/sessions.ts:11`).
- **Cookie `nb_session`** : `HttpOnly`, `Secure`, `SameSite=Lax`, TTL 30 jours (`auth/sessions.ts:20,33-35`, `config.ts:29`). Note : sur `http://localhost`, les navigateurs traitent localhost comme上下文可信, les cookies `Secure` y fonctionnent ; ce n'est pas un défaut.
- **Jetons de partage** : 256 bits (`ids.ts:35`), hachés SHA-256 en base (vérifié : `length(token_hash)` = 32, `hashed=t` pour chaque ligne de `shares`), révocables : `DELETE /api/documents/:id/shares/:shareId` → 204, puis `/api/s/<token>` → 410 « Lien révoqué », seconde révocation → 204 (idempotence), le tout vérifié en direct ; couverture de régression : `server/test/rights.test.ts:152`.
- **Coupure à chaud du WS** : code 4410 (`collab/context.ts:33`), test E2E `f)` (l'invité est coupé quand Alice révoque) et `server/test/collab.test.ts:257` (4401/4403/4404).
- **Observation** : F7 (énumération par temps de réponse au login).

### Exigence 5 : CSRF double-submit + exemption `/api/s/*` : VERIFIÉ

- **Mécanisme** : cookie `_csrf` aléatoire + jeton HMAC dérivé de `CSRF_SECRET` posé dans `x-csrf-token` sur chaque réponse `/api/*` (`app.ts:68-74,125-135`) ; contrôle sur les méthodes mutantes (`:132-134`) ; cookie lisible par le client (`httpOnly:false`, commentaire `:70-72`, assumé pour le double-submit).
- **Exemption invités** : `app.ts:127` (`/api/s/*`), justifiée : le jeton de partage est la preuve.
- **Sondes en direct** : POST sans cookie → 403 « Missing csrf secret » ; cookie et jeton incohérents → 403 « Invalid csrf token » ; paire cohérente → le garde CSRF passe (la requête atteint le garde d'auth, 401). Régression : `server/test/rights.test.ts:87` (403 sans jeton, 201 avec), E2E `a)`.
- **Observation** : F6 (secret par défaut non rejeté en production).

### Exigence 6 : rate-limit, allowList et 429 : VERIFIÉ

- **Réglage** : quota global 120 requêtes / 60 s (`config.ts` `RATE_LIMIT_*`, compose `:80-82`), clé = `request.ip` (`app.ts:80`), en-têtes `x-ratelimit-*` (`:93-97`).
- **Sonde en direct** : 125 appels → 120 × 200 puis 5 × 429 ; corps JSON `{"error":{"code":"rate_limited","message":"Rate limit exceeded, retry in 1 minute"}}`.
- **allowList** : deux exemptions documentées et justifiées (`app.ts:81-89`, commits `25bcbb5` et `d29bb4b`) : ressources statiques hachées (`/assets/`) et polling de statut D7. Régressions : `server/test/rate-limit.test.ts:39-56` (429 au-delà du quota ; assets exemptés ; polling exempté jusqu'à la route).
- **Observation** : F9 (la regex d'exemption vaut pour tout GET en `/renders/<x>`, y compris 404/500). Note informative : `trustProxy: true` (`app.ts:56`) est acceptable car Caddy est la seule entrée et le port du serveur n'est pas publié (pas de `ports:` sur le service `server`).

### Exigence 7 : accès aux données : CONSTAT (moyenne)

- **SQL paramétré** : toutes les requêtes de `server/src/db/queries/*.ts` utilisent des paramètres `$n` (vérification fichier par fichier). Observations : jokers ILIKE non échappés (F8, `documents.ts:59-61`) ; cast `::uuid` sur curseur et identifiant de tâche sans validation préalable (F3, `documents.ts:67`, `renderJobs.ts:64-70`).
- **Droits de l'utilisateur DB** : **NON APPLIQUE** : rôle `notebook` SUPERUSER (F2).
- **Isolation propriétaire** : IDOR vérifié en direct : Bob lit le document d'Alice → 404 ; Bob le renomme → 403 « Droits insuffisants ». Régressions : `server/test/rights.test.ts:127` (404/403), `:202` (asset d'un autre document → 403), `:247` (rendu croisé → 403) ; WS : 4403 sans droit (`collab.test.ts:257`).
- **Path traversal** : `isBareFileName` sur les chemins de résultats (`server/src/render/results.ts:19-25,34-35`) ; sonde `/assets/..%2f..%2fpackage.json` → 200 mais contenu = `index.html` du repli SPA (aucune fuite) ; `/assets/../../etc/passwd` en `--path-as-is` → 403 ; traversal via l'identifiant de tâche → 500 (message PG, F3, sans fuite au-delà).
- **Content-type** : explicite sur les résultats (`routes/render.ts:92-96`, `contentTypeForResult` `results.ts:27`) + `X-Content-Type-Options: nosniff` (Caddy).
- **Tailles d'upload** : 5 Mio par fichier, 10 fichiers (`app.ts:100-108`), détection par octets magiques (`server/src/lib/magic.ts:13`), noms de fichiers assainis (`server/src/lib/sanitize.ts:10`), chemin de stockage déterministe ; limites applicatives : 500 documents par utilisateur et 2 Mio de markdown (`routes/documents.ts:31-32,96-99`).

### Exigence 8 : surface HTTP : CONSTAT (moyenne, fonctionnelle)

- **En-têtes de sécurité** : vérifiés en direct sur `/` et `/api/health` : CSP, HSTS (`max-age=63072000; includeSubDomains`), `nosniff`, `Referrer-Policy`, `Permissions-Policy`, suppression de `Server` (`infra/Caddyfile:31-46`, admin Caddy désactivé `:27`).
- **CORS** : aucun plugin CORS dans `server/src` (grep vide) → aucun en-tête `Access-Control-Allow-Origin` → le navigateur impose le même origine. Pour le WS : origines contrôlées par `allowedOrigins` (`config.ts:47-49`, `hocuspocus.ts:387`), défaut = origine de `PUBLIC_URL`.
- **Limites de corps** : 3 Mio (`app.ts:58`) + multipart 5 Mio (`:100-108`).
- **Routes hors contrat** : les 21 `operationId` d'`contracts/openapi.yaml` (health, register, login, logout, me, listDocuments, createDocument, getDocument, updateDocument ×2, uploadAsset, getAsset, listShares, createShare, revokeShare, renderDocument, renderStatus, renderResult, exportPdf, resolveShare, guestRender, guestRenderStatus, guestRenderResult) couvrent l'intégralité des routes du serveur ; la route auxiliaire `…/result` est bien au contrat (`renderResult` `:468`, `guestRenderResult` `:602`). Quirk de spécification sans impact sécurité : `operationId: updateDocument` dupliqué sur PATCH (`:233`) et DELETE (`:257`).
- **Fuites d'erreur** : messages génériques et sans stacktrace pour les erreurs typées (`errors.ts:59-66,69-82`), sauf messages PG bruts (F3).
- **Défaut fonctionnel** : `GET /` → 403 (F1).

### Exigence 9 : WebSocket : VERIFIÉ

- **`onAuthenticate`** (`hocuspocus.ts:259` puis `:170-196`) : session cookie valide → propriétaire, `readOnly = false` (`:170`) ; sinon partage actif sur le document → `readOnly = (share.role === "read")` (`:186`), imposé par le serveur, conforme au contrat §3 (`contracts/websocket-protocol.md:82,98`). Échecs : 4401/4403/4404 (`collab.test.ts:257`, `failAuth` `:198-211`).
- **Lecture seule non contournable** : le drapeau est posé côté serveur à l'authentification ; les messages bruts d'un invité « read » ne passent pas (contrôle Hocuspocus `readOnly`) ; l'estampage d'awareness écrase pseudo/couleur (`beforeHandleAwareness` `:336`), le client ne peut pas usurper son identité. E2E `e)` (éditeur invité en lecture seule) et `c)` (écriture conjointe).
- **Bornes du contrat §6** : timeout 30 s, file non authentifiée 2 Mio / 500 messages, 4 documents en attente, debounce 2 s / 10 s (`hocuspocus.ts:232-240`) ; message > 1 Mio → fermeture 4411 (`:316-323`).
- **Révocation à chaud** : cache de validité ≤ 5 s (`:85-104`), publication Redis `share:revoked:<shareId>`, contrôle `beforeHandleMessage` → 4410 (`:324-333`) ; test E2E `f)` (coupure en direct) et coupe vérifiée en direct sur la pile (révocation → 410 sur `/api/s`).
- **Observations** : F10 (`maxPayload` absent), F11 (révocation du partage le plus récent).

### Exigence 10 : chaîne d'approvisionnement : VERIFIÉ (note F14)

- **Épingles par digest** : toutes les images du compose sont épinglées `@sha256` (node, texlive, postgres, redis) ; les images de services CI aussi (`infra/ci/pipeline.yml:27,37`) ; `infra/backup.sh:26` épinglée ; tarball pandoc épinglé par sha256 dans `worker.Dockerfile`.
- **npm épinglé** : `npm ci` + `package-lock.json` (Dockerfiles, CI `:51`).
- **Aucun secret dans le dépôt** : scan complet : uniquement des placeholders `change-me-*` (`.env.example`, compose, config, tests) ; `.env` local non suivi par git.
- **Dockerfiles multi-étages non root** : `infra/server.Dockerfile` (étapes web-build, server-build, runtime ; `USER notebook` `:88`), `infra/worker.Dockerfile` (build, runtime texlive épinglé, `USER notebook` `:105`).
- **`cap_drop` / `no-new-privileges`** : sur le worker, vérifiés en inspect (le serveur n'a pas de `cap_drop`, voir F13).
- **`backup.sh`** : image épinglée, `pg_dump` versionné.
- **Évaluation statique de la CI** (critère du brief) : aucun `eval` de contenu du dépôt dans `pipeline.yml` (relu intégralement : étapes typecheck, tests, build, compose up `--wait`, parcours smoke par curl, logs en cas d'échec). Notes : actions épinglées par tag et non par SHA, et pipeline jamais exécutée (F14, dette connue).

### Exigence 11 : fuites d'information dans les journaux : CONSTAT (basse)

- **Aucun secret journalisé** : commentaire explicite (`config.ts:5`), vérification des journaux pino de la pile d'audit : ni mot de passe, ni hash Argon2, ni secret HMAC ; les erreurs 500 sont loggées côté serveur avec stacktrace (`errors.ts:77`) mais le corps client reste générique (hors F3).
- **Fuite constatée** : les jetons de partage apparaissent dans les URLs journalisées (`/api/s/<token>`, 19 occurrences) : F5. Côté Caddy, aucun journal d'accès émis (vérifié empiriquement), donc le `?token=` de l'URL WS n'y aboutit pas en l'état.
- **Côté worker** : `sanitizeError` scrubbe les chemins absolus (`render.ts:418-425`), queues de sortie bornées (`:71`). Le logger par défaut d'Hocuspocus imprime des stacktraces d'échec d'authentification sur la console (constaté : « share revoked »), sans secret.

### Exigence 12 : XSS résiduel : VERIFIÉ (observation F4)

- **HTML brut supprimé** au rendu (`safety.lua:75-96`), vérifié en direct : 0 `<script>`, 0 `<iframe>`, 0 attribut `on*` dans le résultat.
- **Aucun `dangerouslySetInnerHTML`** dans `web/src` (seule frontière : l'iframe de `QuickPreview`, commentaire `:9`).
- **QuickPreview** : `sandbox=""` (aucune capacité : pas de script, pas de formulaire, pas de navigation top-level) + CSP `default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:` injectée dans le `srcDoc` (`QuickPreview.tsx:17,25`).
- **SVG et `data:`** : les images sont inlinées en data URIs par le worker (`inlineHtmlAssets` `render.ts:590-614`, extensions `:574-581`) et servies en contexte `<img>` ; un SVG porteur de script n'exécute pas en contexte image ; la CSP n'autorise `img-src data:` que pour les images, `script-src 'self'` exclut tout script inline.
- **Résiduel** : les href `javascript:` survivent au filtre (F4) mais sont neutralisés en aval (sandbox + CSP), vérifié par clic Playwright réel (0 dialog). Défaut latent, pas une faille ouverte.

---

## 4. Décisions existantes vérifiées (non rejugées)

- **D7 (polling, pas de push WS)** : l'exemption de quota pour `GET …/renders/{jobId}` (`app.ts:85-92`, commit `d29bb4b`) est cohérente avec la décision ; la police côté front (200 ms puis 1 s, plafond d'essais) est documentée en commentaire.
- **D11 (frontière iframe pour l'aperçu)** : `sandbox=""` + CSP propre au contenu : vérifié et conforme.
- **D12 (couches LaTeX)** : les couches (drapeaux, `texmf.cnf`, filtres, montages) sont toutes réellement en place : voir exigence 3.
- **Accès WS non-propriétaire** (utilisateur authentifié par cookie + partage actif en repli, `hocuspocus.ts:181-196`) : c'est le contrat (`contracts/websocket-protocol.md` §3), donc conforme par conception. Seule l'arête F11 est constatée.
- **`trustProxy: true`** : acceptable tant que Caddy est la seule entrée et que le port 3000 n'est pas publié. Note informative.
- **Cookies `Secure` sur `http://localhost`** : les navigateurs traitent localhost comme contexte de confiance ; les cookies `Secure` y fonctionnent. Note, pas un défaut.

---

## 5. Reproduction

Préambule : pile compose lancée avec podman rootless et `.env` local non commité (ports 18080/18443/15432/16379 pour éviter les containers de test backend `nb-pg`/`nb-redis` sur 5432/6379).

```sh
export DOCKER_HOST=unix:///run/user/1000/podman/podman.sock
docker compose up -d --build --wait          # pile d'audit (volumes conservés à la fin)

# suites (85 tests, toutes vertes au moment de l'audit)
npm run test --workspace=worker              # 26/26
npm run test --workspace=server              # 34/34
npm run test --workspace=web                 # 18/18
PUBLIC_URL=http://localhost:18080 npm run test --workspace=e2e   # 7/7
```

Sondes marquantes utilisées pendant l'audit (banc jetable dans `/tmp/opencode`, le brief limitant le commit au présent rapport) :

```sh
# CSRF
curl -si http://localhost:18080/api/health | grep -iE 'set-cookie|x-csrf'
curl -s -X POST http://localhost:18080/api/documents -H 'content-type: application/json' -d '{"title":"x"}'   # 403 sans cookie

# IDOR croisé (deux jars cookie, alice et bob)
curl -s -b bob.jar http://localhost:18080/api/documents/<doc-alice>        # 404
# PATCH bob sur doc alice                                                    # 403

# rate-limit
for i in $(seq 1 125); do curl -s -o /dev/null -w '%{http_code}\n' http://localhost:18080/api/health; done | sort | uniq -c

# cycle de vie d'un partage : 201 -> 200 -> 204 -> 410, hash en base
podman exec <db> psql -U notebook -d notebook -c "SELECT role, revoked_at IS NOT NULL, length(token_hash) FROM shares;"

# traversal et fuites d'erreur
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:18080/assets/..%2f..%2fpackage.json"
curl -s -b alice.jar ".../api/documents/<id>/renders/..%2f..%2fpackage.json/result"   # 500 + message PG

# limits et isolation
podman inspect <worker> --format '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.SecurityOpt}}'
podman exec <db> psql -U notebook -d notebook -c "SELECT rolsuper FROM pg_roles WHERE rolname='notebook';"

# XSS résiduel : clic réel sur le lien javascript: (Playwright, 0 dialog)
# et comparaison des filtres Lua (return el vs return nil, pandoc 3.14)
```

À la fin de l'audit : `docker compose down` (volumes conservés) ; containers `nb-pg`/`nb-redis` (tests backend, ports hôte 5432/6379) intacts.

---

## 6. Dettes connues reportées (phase 3, confirmées)

- La pipeline CI n'a jamais été exécutée (F14) ; le job smoke reste non vérifié en réel.
- Le front invité n'affiche pas de message dédié sur la coupure 4410 (effet UI : fermeture silencieuse, commentaire E2E `f)` `e2e/user-journey.spec.ts:261-263`) ; dette d'ergonomie, sans impact sécurité.
- Les routes auxiliaires `…/result` ont été ajoutées hors contrat puis gelées dans l'openapi en phase 3 ; elles y figurent désormais (`renderResult`, `guestRenderResult`), le critère « routes hors contrat » est donc apuré.

---

## 7. Conclusion

- **Critère de fini** (`security/README.md`) : **satisfait** : aucune faille critique ni haute ouverte.
- **Avant mise en production**, les points à traiter par les agents concernés : F2 (rôle DB en moindre privilège), F1 (sert `index.html` sur `/`), F12 (exposition db/redis et mots de passe), F6 (secret CSRF imposé en production), F13 (limites du conteneur serveur), F14 (exécuter la CI).
- **Latents à corriger quand même** : F4 (`return el` dans le handler `Link` de `safety.lua` + test de fixture), F3 (mapper les erreurs PG), F5 (masquage des jetons dans les journaux), F8, F9, F10, F11.
- Les 12 exigences sont pour 9 d'entre elles vérifiées dans leur intégralité, avec des preuves reproductibles ; les 3 constats restants sont documentés, localisés et outillés de correctifs.

---

## 4. Corrections post-audit (2026-12-20 — V1.0.0)

Les quatre constats retenus comme dettes de la V1 sont corrigés et vérifiés
sur la pile vivante (suite complète : worker 58 · server 64 · web 127 ·
e2e 31 — verts) :

- **F2 (rôle PostgreSQL SUPERUSER)** : `infra/db/000_least_privilege.sh`
  (monté dans `/docker-entrypoint-initdb.d`) crée le rôle applicatif
  `DB_USER` (défaut `notebook`) NOSUPERUSER NOCREATEDB NOCREATEROLE,
  propriétaire de sa base ; `POSTGRES_USER` (défaut `postgres`) ne reste que
  le bootstrap d'administration — PostgreSQL 16+ interdit de dégrader le
  bootstrap superuser, d'où le rôle distinct. La `DATABASE_URL` du server
  pointe sur le rôle applicatif.
  *Vérifié* : `rolsuper = f` pour `notebook` sur les deux bases (pile
  compose + base de tests) ; migrations rejouées et 64 tests server verts
  avec le rôle dégradé.
- **F4 (href `javascript:` survivants)** : le handler `Link` de
  `worker/filters/safety.lua` renvoie désormais l'élément (`return el`),
  comme le handler `Math` — la modification en place (`target = "#"`) est
  enfin conservée. Fixture `[cliquez ici](javascript:…)` + test dédié
  (`<a href="#"`).
  *Vérifié* : 58 tests worker verts ; le rendu de `reference.md` ne
  contient plus `javascript:`.
- **F10 (WebSocket sans `maxPayload`)** : `serverOptions.maxPayload = 2 Mio`
  passé à crossws (étalé dans `new WebSocketServer`), bornant le tampon ws
  avant assemblage de la frame (la vérification Hocuspocus 1 Mio → 4411
  n'arrivait qu'après).
  *Vérifié* : trame de 3 Mio envoyée sur `/collab` → fermeture `1009`
  (Message Too Big) au niveau ws.
- **F13 (conteneur `server` sans limites)** : service aligné sur le worker —
  `deploy.resources.limits` (cpus `1`, memory `1g`, pids `512`),
  `cap_drop: ALL`, `no-new-privileges`, `read_only: true` + tmpfs `/tmp`
  (volumes `uploads` rw / `results` ro inchangés ; process non-root, port
  3000).
  *Vérifié* : `podman inspect` → Memory=1073741824, NanoCpus=1e9,
  Pids=512, ReadonlyRootfs=true, no-new-privileges.

Les autres observations (F1, F3, F5–F9, F11, F12, F14) restent documentées,
sans changement de statut pour la V1.
