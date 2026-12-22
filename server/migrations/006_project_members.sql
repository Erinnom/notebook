-- 006_project_members.sql ------------------------------------------------------
-- Partage de projets entre utilisateurs inscrits (décision D26).
--
-- `project_members` : adhésion d'un utilisateur au projet d'un AUTRE. Le
--   propriétaire reste `projects.owner_id` (quatrième rôle implicite, «
--   owner ») ; les membres sont additifs — le propriétaire n'y figure jamais.
--   Rôles : read | write | manage (géré par CHECK ; la hiérarchie
--   owner > manage > write > read est côté application, lib/guard.ts).
--
-- Suppression en cascade : un projet supprimé emporte ses adhésions ; un
-- utilisateur supprimé (admin, D24) quitte tous les projets où il était membre.

CREATE TABLE IF NOT EXISTS project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('read', 'write', 'manage')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);

CREATE INDEX IF NOT EXISTS project_members_user_idx ON project_members (user_id);