# REPORT : Phase 3 (contrats figés, E2E bout-en-bout, mesures)

Date : 2026-12-15 · Périmètre : `contracts/`, `server/` (rendu + rate-limit), `e2e/` (nouveau
workspace), `README.md`.
Références : `contracts/openapi.yaml`, `contracts/render-job.md`, `contracts/data-model.md`,
`contracts/architecture.md`. Rapports antérieurs : `server/REPORT-phase2.md`,
`worker/REPORT-phase2.md`, `web/REPORT-phase2.md`, `infra/REPORT-phase2.md`.

## 1. État : VERT

- **Tests : 85 verts** sur 4 suites : worker 26/26, server 34/34, web 18/18, E2E Playwright 7/7.
- `npm run typecheck` (`tsc -b` racine, 4 workspaces via project references, décision D8) : vert.
- `npm run build` (web buildé, server/worker compilés, `--if-present`) : vert.
- Parcours utilisateur complet validé contre la stack `docker compose up` (Caddy → server →
  worker → pg → redis, builds de production), volumes conservés.

## 2. Décisions d'orchestrateur appliquées (D1 à D4, D6 à D8)

Décisions reçues, non rediscutées, appliquées puis consignées dans les contrats. (D5, « jetons de
partage stockés hachés SHA-256 », est un ADR Phase 2 déjà implémenté ; cf. `docs/decisions.md`.)

| Déc. | Contenu | Implémentation et trace |
| --- | --- | --- |
| D1 | Routes `GET …/renders/{jobId}/result` (user + guest) avec 200/404/409 | openapi figé sur l'implémentation ; le server renvoie 409 quand la tâche existe mais n'est pas terminée, 404 sinon (inconnue, autre document, absente, nom invalide), commit `37cb2a1` ; test dédié user + guest dans `api.test.ts` |
| D2 | Upload clarifié : 1 à 10 fichiers, réponse = premier créé | openapi + `data-model.md` §2.4 |
| D3 | Convention CSRF double-submit documentée | openapi (description + paramètre `CsrfToken` sur les mutations) ; l'E2E valide la convention (inscription avec retry éventuel sur 403) |
| D4 | 503 additif sur `/api/health` | openapi (schéma « dégradé » : `db`/`redis` en échec) |
| D6 | Persistance `yjs_state` par hooks Hocuspocus, plus d'`extension-database` | dépendance retirée du server, lock régénéré, commit `45b5aba` ; commentaire dans `server/src/collab/hocuspocus.ts` |
| D7 | Polling 200 ms / 40 essais (rapide) + 1 s / 120 essais (fidèle) ; aperçu fidèle = canvas pdfjs | openapi + `render-job.md` §10 + `architecture.md` ; `useRender.ts` conforme |
| D8 | tsconfig racine `tsc -b` | `tsconfig.json` + project references (server test référence worker pour imports croisés), commit `45b5aba` |

## 3. Changements contrats (commit `dbfbb0b`)

- `openapi.yaml` : routes `GET …/renders/{jobId}/result` (user + guest) avec 200 (content-types
  html/pdf), 404 (inconnu / nom invalide / absent) et 409 (pas encore terminé) ; 503 additif sur
  `/api/health` (D4) ; clarification upload 1 à 10 fichiers, réponse = premier créé (D2) ;
  convention CSRF double-submit documentée + paramètre `CsrfToken` (D3) ; polling D7 référencé.
- `data-model.md` §2.4 : convention upload D2.
- `render-job.md` §9/§10 : variables `RENDER_*` du compose côté server (à l'enqueue), pas côté
  worker ; convention de polling front figée (D7). **Vérifié** : le service `worker` de
  `docker-compose.yml` ne porte aucun `RENDER_*` (seulement `NODE_ENV`, `REDIS_URL`,
  `WORKER_CONCURRENCY`) ; les `RENDER_*` sont du service `server`.
- `architecture.md` : persistance `yjs_state` par hooks Hocuspocus (D6) ; aperçu fidèle =
  `pdfjs-dist` en canvas ; flux de rendu sans assainissement côté server (filtres Lua + iframe
  sandbox).

## 4. E2E bout-en-bout (nouveau workspace `e2e/`)

Playwright 1.66.0 (épinglé), chromium, 7 tests séquentiels (mode serial) contre la stack compose.
Chaque acteur a son propre contexte navigateur (cookies isolés). Parcours complet :

| Étape | Vérification |
| --- | --- |
| a | Inscription via l'UI ; convention CSRF double-submit tracée (201 direct, ou 403 puis retry 201) ; cookie `_csrf` posé et lisible |
| b | Création d'un document → l'éditeur s'ouvre, statut `Connecté`, `data-readonly=false` |
| c | Partage écriture → invité dans un second contexte → convergence Yjs dans les deux sens + awareness (`1 pair(s)`) |
| d | Aperçu HTML : frappe → aperçu mis à jour, ressenti médian N=5 + mesure « file → done » côté API |
| e | Partage lecture seule → éditeur invité `data-readonly=true` + garde-fou server (la frappe ne modifie pas le contenu) |
| f | Révocation du partage écriture → l'invité est coupé à chaud (close 4410, edits non convergents) |
| g | Export PDF 10 pages via l'UI (magic `%PDF-`) + aperçu fidèle pdfjs en canvas |

L'E2E crée ses propres comptes/documents (préfixe horodaté), sans toucher aux données existantes.

## 5. Mesures versus cibles

Mesures relevées pendant la suite E2E (résultat console du test g) :

| Mesure | Valeur | Cible | Verdict |
| --- | --- | --- | --- |
| Rendu HTML, file → done (server) | 112 ms | < 300 ms (`render-job.md` : pandoc+filtres, hors file) | atteint |
| HTML ressenti, frappe → aperçu (médiane N=5) | 821 ms | voir analyse ci-dessous | debounce inclus |
| Compilation PDF 10 pages, file → done | 2 520 ms | < 5 s (`render-job.md`) | atteint |
| Export PDF via l'UI (clic → téléchargement) | 59 ms | résultat déjà compilé (dédup hash) | atteint |

**Analyse HTML ressenti.** La cible de 300 ms du contrat est définie « hors file » et « hors
debounce » (`render-job.md` : pandoc+filtres, environ 110 à 150 ms). Le rendu server mesuré à
112 ms file → done (la file y compris) atteint donc la cible. Le ressenti bout-en-bout de 821 ms
(médiane N=5, de la fin de frappe à l'injection dans l'aperçu) inclut le debounce volontaire de
250 ms (brief), le polling de 200 ms (D7), la récupération du résultat, l'injection de l'iframe
sandbox et la marge du harness de test. Comparaisons : Phase 1 (CLI) HTML médian 146 ms ; Phase 2
(smoke compose) HTML ~1 s à froid. Les cibles de rendu sont donc tenues ; la latence ressenti
complète est dominée par le debounce et le polling, qui sont des choix UX (brief/D7), pas de la
latence de rendu.

**Analyse PDF.** 2 520 ms file → done, sous la cible de 5 s pour 10 pages (Phase 1 : médiane
3,44 s ; Phase 2 smoke : 8 s à froid). L'export via l'UI livre le résultat (59 ms lorsque la
compilation est déjà faite, grâce à la dédup par hash du markdown) ; un export à froid inclut la
compilation d'environ 2,5 s.

## 6. Découvertes et correctifs de Phase 3

### Rate limiting (commits `25bcbb5` puis `d29bb4b`)

L'E2E navigateur a mis en évidence deux 429 induits par le quota global (120 req/min par IP) :

1. **Assets statiques** (`/assets/`) : le chargement de la SPA et le worker pdfjs épuisaient le
   budget et servaient un 429 sur les modules de la SPA eux-mêmes (« Setting up fake worker
   failed »). Correctif : allowList `/assets/` dans le rate-limit.
2. **Polling de statut D7** (`GET …/renders/{jobId}`, 200 ms, soit environ 300 req/min) :
   épuisait le budget et servait un 429 sur le statut, ce qui cassait l'aperçu fidèle
   (« Rate limit exceeded »). Le contrat (openapi) ne définit d'ailleurs pas de réponse 429 sur
   cet endpoint. Correctif : allowList du polling de statut (user + invité). Le téléchargement du
   résultat (`…/result`, ponctuel) et les mutations restent bornés.

Test de non-régression : `server/test/rate-limit.test.ts` (3 tests : API bornée → 429, assets
exemptés, statut exempté → 401 jamais 429, résultat → 429). Server porté à 34/34.

### Convergence E2E (commit `ce2a9df`)

L'assertion de convergence portait sur le DOM virtualisé de CodeMirror (`.cm-content` ne rend que
le viewport de l'éditeur) et ratait la ligne quand elle était hors écran. Basculement vers
l'aperçu rapide de chaque pair (`[data-testid=quick-iframe]`, qui rend le document entier) :
l'éditeur étant bound au `Y.Text` partagé, la présence de la ligne dans l'aperçu du pair prouve la
convergence Yjs. C'est aussi l'ancrage fiable utilisé pour le collage de la fixture 10 pages.

### Worker pdfjs (dette résolue, sans changement de code)

La dette Phase 2 « vérifier le bundling du worker pdfjs » est résolue : `pdf.worker.min.mjs?url`
(côté web, aperçu fidèle) bundle un asset séparé de 1,27 Mo (`pdf.worker.min-CIqJB0yW.mjs`)
référencé dans le bundle et servi par le server sous `/assets/` (200). Aucun changement de code
n'a été nécessaire ; la découverte des 429 ci-dessus était l'effet de bord de cet asset sous
charge E2E.

## 7. Dettes techniques et Phase 4

- **CI jamais exercée** : la configuration CI d'`infra/` n'a jamais été déclenchée (pas de remote,
  pas de pipeline). À valider lors de la première publication.
- **Audit sécurité Phase 4** : prévu (injection, SSRF, déni de service, contournement du lecture
  seule, voir `architecture.md`). Piste relevée en Phase 3 : le front invité n'affiche pas de
  message dédié sur la fermeture 4410 (révocation) ; le statut repasse « Connexion… » et les edits
  cessent de converger, ce qui est observable mais mériterait un message explicite en Phase 4.
- **Latence ressenti** : le ressenti bout-en-bout (821 ms) est dominé par le debounce (250 ms) et
  le polling (200 ms). Si une cible plus serrée est demandée, ajuster `QUICK_DEBOUNCE_MS` /
  `QUICK_POLL_MS` dans `web/src/preview/useRender.ts` (arbitrage UX, la cible de rendu 300 ms est
  déjà tenue).

## 8. Commandes de reproduction

```bash
# Stack (podman rootless) : volumes conservés entre les runs
DOCKER_HOST=unix:///run/user/1000/podman/podman.sock docker compose up -d --build --wait

# Suites hors conteneurs (nb-pg/nb-redis requis pour server et worker, ports 5432/6379)
npm run typecheck                     # tsc -b, 4 workspaces
npm run test --workspace=worker       # 26 tests
npm run test --workspace=server       # 34 tests
npm run test --workspace=web          # 18 tests
npm run build                         # web + server + worker

# E2E (stack compose requise)
npx playwright install chromium       # première fois seulement
PUBLIC_URL=http://localhost:18080 npm run test --workspace=e2e   # 7 tests
```

Note d'environnement : le `.env` local utilise `POSTGRES_PORT=15432` et `REDIS_PORT=16379` pour
cohabiter avec `nb-pg`/`nb-redis` (ports 5432/6379) utilisés par les tests backend. Ces overrides
ne sont pas commités (`.env` est ignoré) ; les défauts du projet restent 5432/6379.

## 9. Commits de Phase 3

| Commit | Objet |
| --- | --- |
| `dbfbb0b` | contrat : figer D1 à D4/D7 sur l'implémentation Phase 2 |
| `37cb2a1` | feat(server) : 409 sur `…/renders/{jobId}/result` quand la tâche n'est pas terminée |
| `45b5aba` | chore : retirer `@hocuspocus/extension-database` + tsconfig racine (`tsc -b`) |
| `56db443` | feat(e2e) : workspace Playwright, parcours utilisateur complet (7 tests) |
| `25bcbb5` | fix(server) : allowList rate-limit sur `/assets/` |
| `d29bb4b` | fix(server) : exempter le polling de statut D7 du rate-limit |
| `ce2a9df` | fix(e2e) : convergence via l'aperçu + mesures file → done + typecheck |