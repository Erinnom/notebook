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
 * Supprime un projet et RÉAFFECTE ses documents (jamais de suppression en
 * cascade) : vers le projet le plus ancien restant du même propriétaire ou,
 * à défaut, vers un « Mes documents » fraîchement créé. Transaction unique
 * (réaffectation + suppression) ; `FOR UPDATE` sérialise les delete concurrents.
 */
export async function deleteProject(
  pool: Pool,
  id: string,
): Promise<{ deleted: boolean; targetProjectId: string | null; reassigned: number }> {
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
      return { deleted: false, targetProjectId: null, reassigned: 0 };
    }

    // Projet le plus ancien restant du même propriétaire.
    const { rows: remaining } = await client.query<{ id: string }>(
      `SELECT id FROM projects
        WHERE owner_id = $1 AND id <> $2
        ORDER BY created_at ASC, id ASC
        LIMIT 1`,
      [project.owner_id, id],
    );
    let targetId = remaining[0]?.id ?? null;
    if (!targetId) {
      // Dernier projet : on recrée le projet par défaut pour les documents.
      const { rows: created } = await client.query<{ id: string }>(
        "INSERT INTO projects (owner_id, name) VALUES ($1, 'Mes documents') RETURNING id",
        [project.owner_id],
      );
      targetId = created[0]!.id;
    }

    const moved = await client.query(
      "UPDATE documents SET project_id = $2 WHERE project_id = $1",
      [id, targetId],
    );
    // Les partages suivent les documents (D17 : un partage porte sur le
    // projet) — sinon la FK ON DELETE CASCADE les aurait supprimés.
    await client.query("UPDATE shares SET project_id = $2 WHERE project_id = $1", [id, targetId]);
    await client.query("DELETE FROM projects WHERE id = $1", [id]);
    await client.query("COMMIT");
    return { deleted: true, targetProjectId: targetId, reassigned: moved.rowCount ?? 0 };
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