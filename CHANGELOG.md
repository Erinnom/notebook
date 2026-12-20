# Changelog

Toutes les versions notables de ce projet sont consignées ici.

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

12 exigences vérifiées ; dettes connues et assumées pour la V1 :

- **F2** : rôle PostgreSQL `notebook` SUPERUSER (droits minimaux non appliqués) ;
- **F4** : les `href` `javascript:` survivent au filtre `safety.lua`
  (neutralisés en pratique par la CSP et l'iframe sandboxée) ;
- **F10** : WebSocket sans `maxPayload` ;
- **F13** : conteneur `server` sans limite de ressources (cgroup).

### Qualité

- Tests : server 64 · web 127 · e2e Playwright 31 — verts à la release.
- Décisions d'architecture : `docs/decisions.md` (D1–D17).