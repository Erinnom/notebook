-- 002_projects.sql — couche « projets » (décision D16).
--
-- `projects` : conteneur de documents possédé par un utilisateur. Tout
-- utilisateur a au moins un projet — le projet par défaut « Mes documents »,
-- créé à la demande (routes/projects.ts `ensureDefaultProject`) ou par ce
-- backfill pour les comptes existants.
--
-- `documents.project_id` : rattachement d'un document à son projet.
-- NULLABLE (exigence) : les documents antérieurs restent NULL jusqu'au
-- backfill ci-dessous ; toute création via l'API attribue désormais un
-- projet (explicite ou projet par défaut). La suppression d'un projet
-- n'EFFACE JAMAIS ses documents : la route de suppression les réaffecte
-- (transaction) ; `ON DELETE SET NULL` n'est qu'un filet pour une
-- suppression SQL directe.
--
-- Migration idempotente (garde `IF NOT EXISTS` / `WHERE NOT EXISTS`) :
-- rejouable au démarrage comme dans les tests de backfill.

CREATE TABLE IF NOT EXISTS projects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS projects_owner_updated_idx ON projects (owner_id, updated_at DESC);

ALTER TABLE documents ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS documents_project_idx ON documents (project_id);

-- Backfill 1 : un projet « Mes documents » par utilisateur sans projet
-- (garde → idempotent ; ne touche pas les comptes qui en ont déjà un).
INSERT INTO projects (owner_id, name)
SELECT u.id, 'Mes documents'
  FROM users u
 WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = u.id);

-- Backfill 2 : chaque document sans projet rejoint le projet le plus ancien
-- de son propriétaire (à ce stade tout utilisateur a au moins un projet).
UPDATE documents d
   SET project_id = p.id
  FROM (
    SELECT DISTINCT ON (owner_id) id, owner_id
      FROM projects
     ORDER BY owner_id, created_at ASC, id ASC
  ) p
 WHERE d.project_id IS NULL
   AND p.owner_id = d.owner_id;