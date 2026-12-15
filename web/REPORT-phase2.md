# REPORT Phase 2 FRONT — Notebook `web/`

État : **VERT**. `tsc -b` exit 0, `vite build` OK, 18/18 tests verts dont 1 E2E
collab réel contre le server de dev. Aucune dépendance hors `web/`.

## 1. Périmètre livré

Éditeur Markdown collaboratif complet (CodeMirror 6 + Yjs + provider Hocuspocus),
deux aperçus (rapide HTML sandboxé, fidèle PDF via pdfjs-dist), écrans compte
(login/register), dashboard, gestion des partages, page invité `/s/:token`,
routage protégé, client REST typé avec CSRF.

Fichiers (`web/src/`, 27 fichiers) :

- `api/` : `client.ts` (fetch + `ApiError` + CSRF), `types.ts` (types manuels
  OpenAPI), `index.ts` (facettes typées par ressource).
- `collab/` : `ydoc.ts` (`createCollabDoc`, `initLocalUser`), `provider.ts`
  (Hocuspocus, room = uuid document, auth cookie ou jeton invité).
- `editor/` : `MarkdownEditor.tsx` (yCollab + undoManager), `cursors.ts`
  (étiquettes de présence distantes), `markdown.ts` (nettoyage pseudo).
- `preview/` : `useRender.ts` (pipeline debounce/polling/dédup), `QuickPreview.tsx`
  (iframe `sandbox=""` + CSP meta), `FaithfulPreview.tsx` (pdfjs-dist, canvas).
- `pages/` : Login, Register, Dashboard, Doc, ShareManage, Guest, NotFound.
- `auth.tsx`, `router.tsx`, `components/`, `config.ts`, `styles.css`.

## 2. Dépendances (épinglées, exactes)

Runtime : react 19.3.1, react-dom 19.3.1, react-router 8.5.4, codemirror 6.0.2
(+ @codemirror/state 6.7.6, view 6.44.3, language 6.13.1, lang-markdown 6.5.3,
commands 6.11.2, search 6.7.3, autocomplete 6.20.4, lint 6.9.8), yjs 13.6.33,
y-protocols 1.0.7, lib0 0.2.121, y-codemirror.next 0.3.6, @hocuspocus/provider
4.10.0, pdfjs-dist 6.5.438.

Dev : typescript 5.9.3, vite 8.4.3, @vitejs/plugin-react 6.3.1, vitest 5.1.2,
jsdom 31.3.0, @testing-library/react 16.3.3, @testing-library/dom 10.4.2,
@types/react 19.3.4, @types/react-dom 19.3.0.

Verifiés sur npm les 14 et 15/12/2026 (dernières stables au moment du choix) ;
celles de `docs/decisions.md` respectées à la lettre.

## 3. Choix motivés

1. **Types API manuels, pas de codegen.** Surface réduite (~15 opérations),
   `ApiError` typé (statut + code applicatif), contrôle du cache CSRF impossible
   avec un client généré, aucune étape codegen au build. Un schéma OpenAPI
   stable justifiera `openapi-typescript` en Phase 3 si la surface grossit.
2. **Éditeur : yCollab + plugin de cursors maison.** `yCollab(ytext, awareness,
   {undoManager})` pour la sync standard ; `cursors.ts` ajoute par-dessus les
   étiquettes de pseudo persistantes lues depuis la charge `user` du contrat
   (`pseudo`, `color`, `selection`, `focus`), décorations `RangeSetBuilder` +
   `WidgetType`, rendu via `textContent` (jamais d'injection HTML). Le label
   hover intégré de y-codemirror.next est masqué (`display:none`) : les
   étiquettes contractuelles restent la source de vérité.
3. **ySync ne seed pas le contenu initial.** Le contenu arrive par la sync du
   provider (le server envoie le document persisté à l'`onLoadDocument`) ;
   l'éditeur démarre vide par conception. Évite toute divergence entre le seed
   local et l'état server.
4. **Aperçu rapide : `srcDoc` + `sandbox=""` + CSP meta.** Aucune capacité
   (pas de scripts, formulaires, popups), contenu hostile inerte même si la
   chaîne Markdown contient du `<script>` ou du `<img onerror>`.
5. **Aperçu fidèle : canvas pilotés impérativement, pas d'iframe** (écart
   assumé vs `contracts/architecture.md` « dans une seconde iframe »). PDF.js
   dans une iframe imposerait de franchir la frontière de frames pour chaque
   page ; un conteneur `div` géré hors React (réf + `useEffect`, React n'y
   monte jamais d'enfants) donne le même rendu avec un cycle de vie unique
   (`pdf.loadingTask.destroy()` à la déconstruction).
6. **`useRender` : `RenderApi` injecté** (`{start, status, fetchResult}`), donc
   testable sans DOM ni réseau. Debounce 250 ms (rapide) / 2 s (fidèle),
   `AbortController` + compteurs de génération qui annulent le cycle
   précédent à chaque frappe, dédup par `sourceHash` (SHA-256 `crypto.subtle`,
   repli FNV-1a synchrone si indisponible), skip si le hash est déjà rendu
   avec succès et encore valide.
7. **CSRF côté client : convention server D3, vérifiée par curl.** Le server
   (@fastify/csrf-protection) renvoie le jeton dérivé HMAC dans l'en-tête
   `x-csrf-token` sur chaque réponse `/api` ; la première mutation d'un client
   neuf tombe en 403 « Missing csrf secret » avec `Set-Cookie` + en-tête. Le
   client met en cache l'en-tête reçu (repli lecture du cookie `_csrf`), et
   rejoue la mutation une seule fois avec le jeton frais. Testé en conditions
   réelles (curl + E2E).
8. **DocPage réservé au propriétaire.** Le server renvoie 404 sur
   `GET /api/documents/:id` pour un non-propriétaire même avec un partage
   actif ; les porteurs de lien passent donc par `/s/:token` (route invité).
   L'heuristique `readOnly` du DocPage est conservée en défensif.
9. **Auth invité : jeton dans la config du provider ET query params.**
   `?token=&pseudo=` sur `/collab` (le server lit `requestParameters.get
   ("pseudo")`, défaut « Invité », et estampille pseudo/couleur côté server),
   plus le `token` Hocuspocus dans le message d'auth. Conforme au contrat WS.

## 4. Tests (18, tous verts)

- `test/editor.test.tsx` (6) : réplique Y.Text → DOM CodeMirror, éditions
  locales → Y.Text, étiquette de pair (pseudo + couleur via variable CSS),
  pseudo hostile nettoyé (pas de HTML, borné 64), présence locale publiée
  (focus + offsets Yjs), lecture seule.
- `test/preview.test.tsx` (7) : debounce 250 ms (une seule soumission, markdown
  courant), annulation du cycle précédent (`signals[0].aborted`), polling
  jusqu'à `done` + récupération du résultat, dédup par sourceHash, PDF après
  2 s d'inactivité uniquement avec polling 1 s, propagation `failed`, plafond
  de polling (40 × 200 ms → erreur).
- `test/guest.test.tsx` (4) : lien résolu en lecture seule (bandeau, éditeur
  verrouillé, provider avec jeton/pseudo, rendu invité démarré), formulaire de
  join puis écriture, 404 lien introuvable, 410 lien expiré.
- `test/e2e-collab.test.ts` (1, **réel**, non skippé) : register → document
  semé → partage write → deux providers Hocuspocus invités ; convergence des
  éditions dans les deux sens et awareness estampillée visible de l'autre pair.
  Sonde `/api/health` en tête : `describe.skipIf` propre si le server est absent.

Contraintes d'environnement rencontrées et résolues :

- **jsdom/undici, realm `Event`** : le WebSocket de Node (undici) crée ses
  `Event` dans le realm Node ; jsdom remplace les globaux `Event`/`EventTarget`,
  d'où `ERR_INVALID_ARG_TYPE` à l'ouverture de socket. Le fichier E2E tourne en
  `@vitest-environment node` (aucun DOM utilisé).
- **Pas de cookie par WebSocket en jsdom** : undici n'envoie pas `Cookie` à
  l'upgrade ; l'E2E utilise donc le parcours **jeton de partage invité**
  (l'auth cookie côté server est déjà couverte par `server/test/collab.test.ts`).
- **`crypto.subtle` sous timers fake** : le digest natif ne se résout pas de
  façon fiable dans `advanceTimersByTimeAsync` ; le setup force le repli FNV-1a
  (synchrone) pour toute la suite unitaire, chemin production SHA-256 inchangé.

## 5. Divergences avec les contrats

- **D1 (reportée par BACKEND, confirmée)** : `RenderStatus.resultUrl` pointe
  vers `…/renders/{jobId}/result`, route absente d'`openapi.yaml`. Le front
  résout l'URL relative avec `apiBaseUrl` (`resolveResultUrl`) ; les URLs
  absolues passent telles quelles. À intégrer au contrat.
- **D3 (reportée par BACKEND, adoptée)** : `openapi.yaml` ne dit pas comment le
  SPA reçoit le jeton CSRF. Le client implémente la convention du server
  (en-tête `x-csrf-token` sur chaque réponse + retry 403 unique), vérifiée par
  curl et par l'E2E. À figer dans le contrat en Phase 3.
- **D7, intervalle de polling** : le contrat dit « ~1 s ». Le fidèle pollent à
  1 s (plafond 120). Le rapide pollent à **200 ms** (plafond 40, soit 8 s) :
  les jobs HTML sont courts et l'aperçu doit réagir vite ; écart volontaire,
  documenté ici pour arbitrage.
- **`architecture.md` « seconde iframe »** pour l'aperçu fidèle : remplacé par
  des canvas pdfjs dans un `div` impératif (motivation §3.5, rendu identique).
- **Clé Y.Text `default`** : aucune divergence, confirmée identique au server
  (`YTEXT_KEY = "default"`).
- **Pseudo invité en query param** : aucune divergence, `websocket-protocol.md`
  décrit explicitement `requestParameters.get("pseudo")`.

## 6. Dettes Phase 3

1. **Code splitting** : bundle 1,53 MB (avertissement Vite >500 kB). Pages en
   `React.lazy`, import dynamique de pdfjs-dist.
2. **`@testing-library/user-event`** non installé (règle : pas de dépendance
   hors périmètre validé) ; les tests utilisent `fireEvent`.
3. **E2E navigateur complet** (Playwright) : le parcours visiteur réel avec
   cookies et upgrade WS n'est testable qu'en vrai navigateur.
4. **Figer la convention CSRF dans `openapi.yaml`** avec BACKEND (D3).
5. **Worker pdfjs-dist en prod** : vérifier le chemin du worker dans le bundle
   de production (config Caddy/worker file).
6. **Push `render:done`** (amélioration D7 prévue par le contrat WS) pour
   supprimer le polling.

## 7. Reproduction

```bash
# Infra + server (depuis la racine du repo)
podman start nb-pg nb-redis
DATABASE_URL="postgres://notebook:dev@localhost:5432/notebook" \
REDIS_URL="redis://localhost:6379" UPLOADS_DIR="/tmp/nb-uploads" \
RESULTS_DIR="/tmp/nb-results" PORT=3000 \
nohup npm run dev --workspace @notebook/server > /tmp/nb-server.log 2>&1 &

# Vérifications FRONT
npx tsc -b web
npm test --workspace @notebook/web        # 18 tests ; l'E2E saute si :3000 est éteint
npm run build --workspace @notebook/web
npm run dev --workspace @notebook/web     # http://localhost:5173 (proxy /api, /collab)
```

Smoke dev vérifié le 15/12/2026 : shell SPA servi sur :5173, proxy
`/api/health` → `{"status":"ok","db":"ok","redis":"ok"}`.