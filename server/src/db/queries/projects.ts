/**
 * queries/projects.ts — projets (décision D16).
 *
 * Un projet est un conteneur de documents possédé par un utilisateur. Le
 * projet par défaut « Mes documents » est créé À LA DEMANDE
 * (`ensureDefaultProject`) : c'est le point d'attribution du premier projet
 * des nouveaux comptes (aucun hook à l'inscription).
 */

import type { Pool } from "pg";

export interface ProjectRow {
  id: string;
  owner_id: string;
  name: string;
  created_at: Date;
  updated_at: Date;
}

export interface ProjectSummaryRow extends ProjectRow {
  document_count: number;
}

const PROJECT_COLUMNS = "id, owner_id, name, created_at, updated_at";

/** Projets d'un utilisateur + nombre de documents actifs, tri : modification décroissante. */
export async function listProjects(pool: Pool, ownerId: string): Promise<ProjectSummaryRow[]> {
  const { rows } = await pool.query<ProjectRow & { document_count: string }>(
    `SELECT p.id, p.owner_id, p.name, p.created_at, p.updated_at,
            (SELECT count(*)::text FROM documents d
              WHERE d.project_id = p.id AND d.deleted_at IS NULL) AS document_count
       FROM projects p
      WHERE p.owner_id = $1
      ORDER BY p.updated_at DESC, p.id DESC`,
    [ownerId],
  );
  return rows.map((row) => ({ ...row, document_count: Number(row.document_count) }));
}

export async function getProject(pool: Pool, id: string): Promise<ProjectRow | null> {
  const { rows } = await pool.query<ProjectRow>(
    `SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function createProject(
  pool: Pool,
  input: { ownerId: string; name: string },
): Promise<ProjectRow> {
  const { rows } = await pool.query<ProjectRow>(
    `INSERT INTO projects (owner_id, name)
     VALUES ($1, $2)
     RETURNING ${PROJECT_COLUMNS}`,
    [input.ownerId, input.name],
  );
  return rows[0]!;
}

/** Renomme un projet (touche `updated_at` — le tri « modification » suit). */
export async function renameProject(pool: Pool, id: string, name: string): Promise<ProjectRow | null> {
  const { rows } = await pool.query<ProjectRow>(
    `UPDATE projects SET name = $2, updated_at = now()
      WHERE id = $1
      RETURNING ${PROJECT_COLUMNS}`,
    [id, name],
  );
  return rows[0] ?? null;
}

/**
 * Supprime un projet et son contenu EN CASCade (décision utilisateur
 * 2026-12-18 — remplace la réaffectation D16 v1) : documents du projet (y
 * compris ceux à la corbeille), leurs assets et jobs de rendu (cascade DB
 * depuis documents) et partages du projet. Transaction unique ; `FOR UPDATE`
 * sérialise les delete concurrents.
 *
 * Retourne les ids des documents supprimés : la route purge ensuite leurs
 * dossiers d'images sous UPLOADS_DIR (le système de fichiers vit hors
 * transaction — best effort après COMMIT).
 */
export async function deleteProject(
  pool: Pool,
  id: string,
): Promise<{ deleted: boolean; documentIds: string[] }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<ProjectRow>(
      `SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const project = rows[0];
    if (!project) {
      await client.query("COMMIT");
      return { deleted: false, documentIds: [] };
    }

    const docs = await client.query<{ id: string }>(
      "SELECT id FROM documents WHERE project_id = $1",
      [id],
    );
    // Les assets et render_jobs suivent les documents (ON DELETE CASCADE).
    await client.query("DELETE FROM documents WHERE project_id = $1", [id]);
    // Les partages portent sur le projet (D17) — la FK CASCADE du projet les
    // emporterait quand même ; suppression explicite pour la clarté.
    await client.query("DELETE FROM shares WHERE project_id = $1", [id]);
    await client.query("DELETE FROM projects WHERE id = $1", [id]);
    await client.query("COMMIT");
    return { deleted: true, documentIds: docs.rows.map((r) => r.id) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Projet par défaut d'un utilisateur : le plus ANCIEN de ses projets ; créé à
 * la demande (« Mes documents ») si aucun n'existe — point d'attribution du
 * premier projet des nouveaux comptes (D16). Race tolérée : deux créations
 * concurrentes donnent deux projets (sans contrainte d'unicité sur le nom),
 * le plus ancien faisant foi par la suite.
 */
export async function ensureDefaultProject(pool: Pool, ownerId: string): Promise<ProjectRow> {
  const { rows } = await pool.query<ProjectRow>(
    `SELECT ${PROJECT_COLUMNS} FROM projects
      WHERE owner_id = $1
      ORDER BY created_at ASC, id ASC
      LIMIT 1`,
    [ownerId],
  );
  if (rows[0]) return rows[0];
  return createProject(pool, { ownerId, name: "Mes documents" });
}