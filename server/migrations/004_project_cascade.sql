-- 004_project_cascade.sql — la suppression d'un projet devient CASCade
-- (décision utilisateur 2026-12-18, remplace la réaffectation D16 v1).
--
-- Avant : la suppression d'un projet RÉAFFECTAIT ses documents au projet le
-- plus ancien restant (ou à un « Mes documents » fraîchement créé). Désormais
-- supprimer un projet supprime son contenu : documents (y compris ceux à la
-- corbeille), leurs assets et jobs de rendu (cascade depuis documents), et les
-- partages du projet.
--
-- L'application le fait explicitement (queries/projects.deleteProject,
-- transaction unique ; la route purge ensuite les dossiers d'images sous
-- UPLOADS_DIR). Cette FK n'est qu'un filet pour une suppression SQL directe :
-- elle doit refléter la sémantique applicative — SET NULL orphelinerait les
-- documents, CASCADE les supprime avec le projet.
-- shares.project_id est déjà ON DELETE CASCADE (migration 003).

ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_project_id_fkey;

ALTER TABLE documents
  ADD CONSTRAINT documents_project_id_fkey
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;