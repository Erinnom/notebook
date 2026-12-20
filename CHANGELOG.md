# Changelog

Toutes les versions notables de ce projet sont consignées ici.

## Non publié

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