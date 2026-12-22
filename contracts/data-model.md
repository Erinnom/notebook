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
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,  -- D17 : le partage porte le PROJET (tous ses documents)
  created_by   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL,                -- SHA-256 du jeton URL (≥ 128 bits d'entropie)
  role         text NOT NULL CHECK (role IN ('read', 'write')),
  expires_at   timestamptz,                   -- NULL = pas d'expiration
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE UNIQUE INDEX shares_token_hash_key ON shares (token_hash);
CREATE INDEX shares_project_idx ON shares (project_id);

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

-- 002_projects.sql -----------------------------------------------------------
-- Couche « projets » (décision D16) : conteneur de documents. Le projet par
-- défaut « Mes documents » est créé À LA DEMANDE (ensureDefaultProject) —
-- point d'attribution du premier projet des nouveaux comptes — et par le
-- backfill ci-dessous pour les comptes existants.

CREATE TABLE IF NOT EXISTS projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projects_owner_updated_idx ON projects (owner_id, updated_at DESC);

-- Rattachement d'un document à son projet. NULLABLE : les documents antérieurs
-- restent NULL jusqu'au backfill ; toute création via l'API attribue un projet.
-- La suppression d'un projet supprime ses documents EN CASCade (décision
-- utilisateur 2026-12-18) : la route le fait explicitement (transaction
-- unique) ; cette FK — passée ON DELETE CASCADE par la migration 004 — n'est
-- qu'un filet pour une suppression SQL directe.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS documents_project_idx ON documents (project_id);

-- Backfill (idempotent — gardes WHERE/IF NOT EXISTS) :
-- 1. un projet « Mes documents » par utilisateur sans projet ;
-- 2. chaque document sans projet rejoint le projet le plus ancien de son
--    propriétaire.
INSERT INTO projects (owner_id, name)
SELECT u.id, 'Mes documents' FROM users u
 WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = u.id);

UPDATE documents d
   SET project_id = p.id
  FROM (SELECT DISTINCT ON (owner_id) id, owner_id FROM projects
         ORDER BY owner_id, created_at ASC, id ASC) p
 WHERE d.project_id IS NULL AND p.owner_id = d.owner_id;

-- 003_share_project.sql -------------------------------------------------------
-- Décision D17 : le partage porte le PROJET. `shares.project_id` (FK projects,
-- ON DELETE CASCADE) remplace `shares.document_id`. Migration en trois temps,
-- idempotente (rejouable — gardes `IF NOT EXISTS` + bloc conditionnel) :
--
--  1. ajout de `project_id` NULLABLE puis rétro-migration depuis le document
--     pointé (document.project_id ; à défaut le projet le plus ancien du
--     propriétaire — même repli que 002) ;
--  2. DÉDUPLICATION au plus grossier PAR PROJET : les partages convergent vers
--     un seul lien par projet — le PLUS RÉCENT est conservé (created_at
--     décroissant ; à égalité last_used_at puis id, résultat déterministe) ;
--     les autres sont supprimés (jetons révoqués de fait) ;
--  3. `project_id` NOT NULL, `shares_project_idx`, suppression de
--     `document_id` (cascade assurée par projects ON DELETE CASCADE ; à la
--     suppression d'un projet, les shares ET les documents sont supprimés
--     en cascade — décision utilisateur 2026-12-18).

ALTER TABLE shares ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE CASCADE;
-- (rétro-migration conditionnée à la présence de `document_id` — voir le
-- fichier server/migrations/003_share_project.sql)
DELETE FROM shares
 WHERE id NOT IN (
   SELECT DISTINCT ON (project_id) id FROM shares
    ORDER BY project_id, created_at DESC, COALESCE(last_used_at, to_timestamp(0)) DESC, id DESC
 );
ALTER TABLE shares ALTER COLUMN project_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS shares_project_idx ON shares (project_id);
DROP INDEX IF EXISTS shares_document_idx;
ALTER TABLE shares DROP COLUMN IF EXISTS document_id;

-- 004_project_cascade.sql ------------------------------------------------------
-- La suppression d'un projet devient CASCade (décision utilisateur
-- 2026-12-18) : la FK documents.project_id passe à ON DELETE CASCADE
-- (filet pour une suppression SQL directe — l'application le fait
-- explicitement, queries/projects.deleteProject).
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_project_id_fkey;
ALTER TABLE documents
  ADD CONSTRAINT documents_project_id_fkey
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;

-- 005_admin.sql ---------------------------------------------------------------
-- Administration de l'instance (décision D24) + comptes SSO (décision D25).
CREATE TABLE IF NOT EXISTS settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;

-- Un compte créé par SSO n'a pas de mot de passe local (D25) :
-- la connexion passe par l'IdP ; un admin peut en (ré)attribuer un.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE IF NOT EXISTS user_identities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issuer     text NOT NULL,
  subject    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS user_identities_issuer_subject_key
  ON user_identities (issuer, subject);
CREATE INDEX IF NOT EXISTS user_identities_user_idx ON user_identities (user_id);

-- 006_project_members.sql -----------------------------------------------------
-- Partage de projets entre utilisateurs inscrits (décision D26).
CREATE TABLE IF NOT EXISTS project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('read', 'write', 'manage')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);

CREATE INDEX IF NOT EXISTS project_members_user_idx ON project_members (user_id);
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

- **Décision D17** : un lien de partage porte le **PROJET** — il ouvre tous les
  documents du projet, présents et à venir (rétro-migration `document_id →
  project_id` par la migration 003 ; déduplication au plus grossier par projet,
  en cas de divergence le lien le plus récent est conservé).
- Création : le server génère 32 octets aléatoires (`crypto.randomBytes`), encode le
  jeton URL en base64url (43 caractères), stocke `SHA-256(jeton)`. Le jeton en clair
  n'apparaît qu'une fois dans la réponse (jamais en base, jamais en log).
- Résolution (invité) : `SHA-256(jeton)` → ligne `shares` ; refus si `revoked_at`
  est non NULL ou `expires_at < now()`. La résolution renvoie le projet et la
  liste de TOUS ses documents (tri `updated_at DESC`). `last_used_at` mis à jour
  (au plus 1/minute par share pour éviter les écritures folles).
- Un même projet peut porter plusieurs liens (rôles/expirations différents) ;
  la limite (50 liens actifs par projet) s'applique par projet.
- La révocation (`revoked_at = now()`) est immédiate et porte sur TOUT le projet :
  les connexions WS sont coupées via `beforeHandleMessage` (relecture du contexte)
  — voir protocole WS §Révocation.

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

### 2.6 Projets (décision D16)

- Un document appartient à un **projet** (`documents.project_id`) ; un projet
  appartient à un utilisateur (`projects.owner_id`, cascade sur suppression du
  compte).
- **Projet par défaut « Mes documents »** : créé À LA DEMANDE (`ensureDefaultProject`)
  — au premier `GET /api/projects` ou à la première création de document sans
  `projectId` ; backfill du même nom pour les comptes existants (migration 002).
- **Création de document** : projet obligatoire — `projectId` explicite (propriété
  vérifiée, sinon 404) OU le projet le plus ancien de l'utilisateur (défaut).
- **Suppression de projet** : **cascade** (décision utilisateur 2026-12-18 —
  remplace la réaffectation D16 v1) : documents du projet (y compris ceux à la
  corbeille), assets, jobs de rendu et partages sont supprimés (transaction
  unique, `FOR UPDATE`) ; la route purge les dossiers d'images UPLOADS_DIR des
  documents supprimés. Si c'était le dernier projet, « Mes documents » est
  recréé à la demande au prochain `GET /api/projects` (`ensureDefaultProject`).
- Un projet d'un autre utilisateur est indistinguable d'un projet inexistant
  (404 — pas d'énumération possible).

### 2.7 Administration, inscription et SSO (décisions D24/D25)

- **Administrateur** : un utilisateur classique avec `users.is_admin = true` —
  le **PREMIER compte créé** sur une instance vide (assistant `/launchpad`)
  l'est automatiquement. L'admin gère les comptes (liste, mot de passe,
  suppression en cascade) et la bascule d'inscription (`settings`).
- **Inscription** : clé `settings.registration_enabled` (défaut `true`).
  Fermée → 403 à `/api/auth/register`, **sauf instance vide** (la priorité
  va à l'assistant : un lancement neuf est toujours ammorçable).
- **Suppression de compte (admin)** : cascade SQL (projets possédés,
  documents, assets, jobs, partages, adhésions `project_members`) + purge
  best-effort des dossiers d'images. Garde applicative : soi-même → 409 ;
  dernier administrateur → 409.
- **Comptes SSO** : `password_hash` NULLABLE (migration 005). Une connexion
  OIDC réussie **provisionne** le compte : identité `(issuer, subject)` déjà
  connue → connexion ; email déjà connu → **rattachement** de l'identité au
  compte existant (les deux connexions coexistent) ; sinon création (pseudo
  dérivé du profil fourni par l'IdP). Un admin peut ensuite (ré)attribuer un
  mot de passe local à un compte SSO.
- **Le SSO se configure par variables d'environnement uniquement**
  (`OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, …) — aucune
  table ne le porte ; l'API n'en expose que l'état (`enabled`).

### 2.8 Membres de projets (décision D26)

- Un projet d'un utilisateur peut être partagé à d'autres **comptes inscrits**
  (`project_members`, clé primaire `(project_id, user_id)`). L'adhésion ouvre
  TOUS les documents du projet, présents et à venir — comme un lien de
  partage, mais entre utilisateurs authentifiés.
- **Rôles** : `read` / `write` / `manage` (CHECK en base). Le **propriétaire**
  est un rôle implicite au-dessus (hiérarchie `owner > manage > write > read`,
  `server/src/lib/guard.ts` ROLE_RANK) ; il ne figure jamais dans
  `project_members`.
- **Gestion** (ajouter, changer le rôle, retirer) : propriétaire ou membre
  `manage`. **Suppression du projet** : propriétaire uniquement (un membre
  `manage` qui tente la suppression obtient 403). **Transfert** : le
  propriétaire cède à un membre ; l'ancien propriétaire devient membre
  `manage`. **Quitter** : `DELETE …/members/me` (membre uniquement, 409
  pour le propriétaire).
- Ajout par **email** : compte inscrit requis (sinon 404 — pas
  d'énumération), doublon/propriétaire → 409.
- Confidentialité conservée (D16) : sans adhésion, projet et documents sont
  indistingposables d'absents (404). La liste `GET /api/documents` inclut les
  documents des projets où l'utilisateur est membre.
- **Collaboration WS** : l'authentification Hocuspocus vérifie l'adhésion
  AVANT le repli sur le lien de partage — rôle `read` → scope `readonly`,
  `write`/`manage` → `read-write`, sans accès → fermeture 4403.
- Cascades : suppression d'un projet → adhésions ; suppression d'un compte →
  l'utilisateur quitte tous les projets où il était membre.

## 3. Volume et bornes (anti-abus)

| Entité | Borne v1 |
|--------|----------|
| Taille markdown d'un document | 2 MiB (refus d'upload au-delà, débounce de sauvegarde) |
| Images | 5 MiB/image, 10/image/téléversement, 200 images/document |
| Documents par utilisateur | 500 |
| Liens de partage par document | 50 |
| Tâches de rendu | rate limit par utilisateur/invité (voir openapi) |
| `yjs_state` | pas de borne dure, alarme log > 20 MiB |