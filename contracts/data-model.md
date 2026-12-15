# Modèle de données — PostgreSQL 18

Statut : **Phase 0 — contrat, en attente de validation.**
Conventions : UUID v7 (identifiants primaires, `gen_random_uuid()` suffit en v1 ;
l'ordre temporel n'est pas critique), horodatages `timestamptz` en UTC,
noms de tables en `snake_case` pluriel.

Migrations : fichiers SQL numérotés dans `server/migrations/`
(`001_init.sql`, …), appliqués au démarrage du `server` par un mini-migrateur maison
(table `schema_migrations(version, applied_at)` — transaction par fichier, aucune
dépendance externe). Pas d'ORM : `pg` + SQL paramétré.

## 1. DDL

```sql
-- 001_init.sql ---------------------------------------------------------------

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,                -- Argon2id (encodage PHC complet)
  pseudo        text NOT NULL,                -- nom affiché (1..64)
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL,                 -- SHA-256 du jeton cookie (32 octets)
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,           -- glissant : repoussé à l'usage (max 30 j)
  ip          inet,                           -- préférence traçabilité (peut être NULL)
  user_agent  text
);
CREATE UNIQUE INDEX sessions_token_hash_key ON sessions (token_hash);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              text NOT NULL DEFAULT 'Sans titre',   -- 1..200
  yjs_state          bytea,                   -- snapshot binaire Y.Doc (source de vérité)
  content_md         text,                    -- snapshot markdown dérivé (export/recherche)
  latest_pdf_job_id  uuid,                    -- FK différée vers render_jobs (ci-dessous)
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz              -- corbeille logicielle (30 j)
);
CREATE INDEX documents_owner_idx ON documents (owner_id) WHERE deleted_at IS NULL;

CREATE TABLE shares (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  created_by   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL,                -- SHA-256 du jeton URL (≥ 128 bits d'entropie)
  role         text NOT NULL CHECK (role IN ('read', 'write')),
  expires_at   timestamptz,                   -- NULL = pas d'expiration
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE UNIQUE INDEX shares_token_hash_key ON shares (token_hash);
CREATE INDEX shares_document_idx ON shares (document_id);

CREATE TABLE assets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  filename      text NOT NULL,                -- nom d'origine (affiché), borné 200
  mime          text NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/gif','image/webp')),
  byte_size     integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 5242880),  -- ≤ 5 MiB
  sha256        bytea NOT NULL,               -- empreinte du contenu (dédup + intégrité)
  storage_path  text NOT NULL,                -- uploads/<document_id>/<asset_id>.<ext>
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assets_document_idx ON assets (document_id);

CREATE TABLE render_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- == jobId BullMQ
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  requested_by  uuid,                        -- users.id ou NULL si invité
  format        text NOT NULL CHECK (format IN ('html', 'pdf')),
  status        text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','done','failed','cancelled')),
  source_hash   bytea NOT NULL,             -- SHA-256 du markdown rendu (anti-rendu identique en double)
  result_path   text,                        -- render-results/<id>.pdf|html quand done
  error         text,                        -- message court en cas d'échec
  timings_ms    jsonb,                       -- {pandoc, latex, total} mesurés par le worker
  page_count    integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX render_jobs_document_idx ON render_jobs (document_id, created_at DESC);

ALTER TABLE documents
  ADD CONSTRAINT documents_latest_pdf_job_fk
  FOREIGN KEY (latest_pdf_job_id) REFERENCES render_jobs(id) ON DELETE SET NULL;
```

## 2. Règles d'usage

### 2.1 Authentification

- **Inscription** : `email` validé au format, `password_hash` Argon2id (paramètres
  épinglés dans le contrat de sécurité : m=64 MiB, t=3, p=4 minimum), `pseudo` unique
  par utilisateur (pas de contrainte d'unicité globale en v1).
- **Session** : jeton opaque 256 bits (32 octets aléatoires) envoyé en cookie
  `nb_session` ; en base, SHA-256 du jeton. Cookie : `HttpOnly`, `Secure`,
  `SameSite=Lax`, `Path=/`, `Max-Age=30d` (expiration glissante : le server repousse
  `expires_at` à chaque requête authentifiée, au plus une fois par heure par session).
- Déconnexion : suppression de la ligne. Révocation de toutes les sessions d'un
  utilisateur : `DELETE FROM sessions WHERE user_id = …`.

### 2.2 Documents et Yjs

- `yjs_state` est la **source de vérité** : snapshot binaire complet du Y.Doc
  (encodage `Y.encodeStateAsUpdateV2(doc)`), écrit par le hook `onStoreDocument`
  (débounce Hocuspocus, ~2 s ; flush à `onDisconnect` et à l'arrêt propre).
- `content_md` est un **dérivé** : régénéré depuis le Y.Doc (`Y.encodeStateAsUpdateV2`
  appliqué sur un doc vierge puis extraction du texte) à la même occasion que
  `yjs_state`. Jamais écrit depuis le client. Sert à : export `.md`, recherche (v2),
  affichage hors-ligne. En cas de divergence, `yjs_state` gagne toujours.
- Nouvelle création : `yjs_state = NULL` → Hocuspocus `onLoadDocument` renvoie un
  Y.Doc vide ; le premier `onStoreDocument` matérialise le binaire.
- Suppression : `deleted_at` (corbeille 30 j) ; purge définitive par tâche planifiée
  (suppression des assets et des lignes).

### 2.3 Partages

- Création : le server génère 32 octets aléatoires (`crypto.randomBytes`), encode le
  jeton URL en base64url (43 caractères), stocke `SHA-256(jeton)`. Le jeton en clair
  n'apparaît qu'une fois dans la réponse (jamais en base, jamais en log).
- Résolution (invité) : `SHA-256(jeton)` → ligne `shares` ; refus si `revoked_at`
  est non NULL ou `expires_at < now()`. `last_used_at` mis à jour (au plus 1/minute
  par share pour éviter les écritures folles).
- Un même document peut porter plusieurs liens (rôles/expirations différents).
- La révocation (`revoked_at = now()`) est immédiate : les connexions WS sont coupées
  via `beforeHandleMessage` (relecture du contexte) — voir protocole WS §Révocation.

### 2.4 Assets (images)

- Upload `multipart` borné (5 MiB/fichier, 10 fichiers/réquête) ; type vérifié par
  **signature binaire** (magic bytes), pas seulement le `Content-Type` déclaré.
- Réponse API (décision D2, figée Phase 3) : le téléversement accepte 1 à 10
  fichiers, **tous créés**, mais la réponse est le **PREMIER Asset créé**
  (convention actuelle du server, `openapi.yaml` operationId `uploadAsset`).
  Les autres assets restent récupérables par id. Le SPA n'envoie qu'un fichier
  à la fois — la convention ne concerne que les clients multipart directs.
- `storage_path` déterministe : `uploads/<document_id>/<asset_id>.<ext>` — aucune
  part du nom d'origine dans le chemin (prévient la traversée de répertoire).
- Références dans le markdown : `![alt](asset:<asset_id>)` (schéma personnalisé résolu
  par le worker depuis le montage `uploads` en lecture seule). Toute autre URL
  (`http:`, `data:`, chemin absolu) est **retirée** par le filtre Lua à la compilation.
- Déduplication optionnelle par `sha256` (v1.1) ; en v1, écriture systématique.

### 2.5 Rendus

- `render_jobs.id` est aussi l'identifiant BullMQ (`jobId`) : corrélation directe.
- Anti-double-rendu : si une tâche `queued|running` existe pour le même
  `(document_id, source_hash, format)`, la tâche existante est retournée
  (pas d'enfilement dupliqué) — protège contre les rafales de frappe.
- Le worker écrit `result_path`, `timings_ms`, `page_count`, `status` via le return
  value BullMQ ; le `server` (qui consomme l'événement `completed`/`failed` ou police
  le statut) met à jour la ligne. **Le worker n'écrit jamais en base** : il renvoie
  tout dans la valeur de retour de la tâche ; c'est le server qui persiste.
  > Conséquence : le front ne police pas la base, il police `GET /renders/{jobId}`
  > qui lit `render_jobs` (maj par le server à la complétion détectée par polling
  > Redis côté server, ou événement BullMQ). Décision : le server écoute les
  > événements BullMQ (`completed`, `failed`) pour maj `render_jobs`.

## 3. Volume et bornes (anti-abus)

| Entité | Borne v1 |
|--------|----------|
| Taille markdown d'un document | 2 MiB (refus d'upload au-delà, débounce de sauvegarde) |
| Images | 5 MiB/image, 10/image/téléversement, 200 images/document |
| Documents par utilisateur | 500 |
| Liens de partage par document | 50 |
| Tâches de rendu | rate limit par utilisateur/invité (voir openapi) |
| `yjs_state` | pas de borne dure, alarme log > 20 MiB |