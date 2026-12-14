-- 001_init.sql ---------------------------------------------------------------
-- Miroir strict de contracts/data-model.md §1 (DDL).
-- Conventions : UUID v4 (gen_random_uuid()), timestamptz UTC, snake_case pluriel.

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