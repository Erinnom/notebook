-- 003_share_project.sql — le partage porte sur le PROJET (décision D17).
--
-- `shares.project_id` remplace `shares.document_id` : un lien de partage
-- ouvre TOUS les documents du projet (y compris ceux créés ensuite), et la
-- révocation porte sur le projet. Migration en trois temps :
--
--  1. ajout de `project_id` NULLABLE + rétro-migration depuis le document
--     (document.project_id ; à défaut le projet le plus ancien du
--     propriétaire — même repli que la migration 002) ;
--  2. DÉDUPLICATION au plus grossier PAR PROJET : plusieurs partages sur des
--     documents différents d'un même projet convergeaient vers un seul lien.
--     On conserve le PLUS RÉCENT (created_at décroissant ; à égalité, le plus
--     récemment utilisé — last_used_at — puis l'id, pour un résultat
--     déterministe) ; les autres sont supprimés (jetons révoqués de fait) ;
--  3. `project_id` NOT NULL, index projet, suppression de `document_id`
--     (plus aucune requête ne le référence : la cascade est assurée par
--     projects ON DELETE CASCADE + la réaffectation des documents ET des
--     shares à la suppression d'un projet — queries/projects.deleteProject).
--
-- Migration idempotente (gardes `IF NOT EXISTS` / `IS NULL` + bloc conditionnel
-- sur la présence de `document_id`) : rejouable au démarrage comme dans les
-- tests de déploiement sur base existante.

ALTER TABLE shares ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE CASCADE;

-- Rétro-migration : seulement si l'ancien schéma (document_id) est présent.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_name = 'shares' AND column_name = 'document_id'
  ) THEN
    -- 1a : le projet du document pointé par le partage.
    UPDATE shares s
       SET project_id = d.project_id
      FROM documents d
     WHERE d.id = s.document_id
       AND s.project_id IS NULL
       AND d.project_id IS NOT NULL;

    -- 1b : document sans projet (données antérieures à 002 non rattachées)
    --      → le projet le plus ancien du propriétaire (created_by : seul le
    --      propriétaire crée des partages).
    UPDATE shares s
       SET project_id = p.id
      FROM (
        SELECT DISTINCT ON (owner_id) id, owner_id
          FROM projects
         ORDER BY owner_id, created_at ASC, id ASC
      ) p
     WHERE s.project_id IS NULL
       AND p.owner_id = s.created_by;
  END IF;
END $$;

-- Déduplication : un seul partage par projet — le plus récent.
DELETE FROM shares
 WHERE id NOT IN (
   SELECT DISTINCT ON (project_id) id
     FROM shares
    ORDER BY project_id,
             created_at DESC,
             COALESCE(last_used_at, to_timestamp(0)) DESC,
             id DESC
 );

ALTER TABLE shares ALTER COLUMN project_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS shares_project_idx ON shares (project_id);

DROP INDEX IF EXISTS shares_document_idx;

ALTER TABLE shares DROP COLUMN IF EXISTS document_id;