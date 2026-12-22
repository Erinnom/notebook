/**
 * queries/members.ts — adhésions aux projets d'autrui (décision D26).
 *
 * Rôles : read | write | manage (CHECK SQL). Le propriétaire n'est JAMAIS un
 * membre — son rôle implicite « owner » est au-dessus de tout (hiérarchie
 * côté application : lib/guard.ts).
 */

import type { Pool } from "pg";

export type MemberRole = "read" | "write" | "manage";
/** Rôle effectif sur un projet : propriétaire implicite ou adhésion. */
export type ProjectRole = "owner" | MemberRole;

export interface MemberRow {
  user_id: string;
  email: string;
  pseudo: string;
  role: MemberRole;
  created_at: Date;
}

export interface SharedProjectRow {
  id: string;
  name: string;
  owner_id: string;
  owner_pseudo: string;
  role: MemberRole;
  document_count: number;
  updated_at: Date;
}

/** Membres d'un projet (hors propriétaire), tri pseudo. */
export async function listMembers(pool: Pool, projectId: string): Promise<MemberRow[]> {
  const { rows } = await pool.query<MemberRow>(
    `SELECT m.user_id, u.email, u.pseudo, m.role, m.created_at
       FROM project_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.project_id = $1
      ORDER BY lower(u.pseudo)`,
    [projectId],
  );
  return rows;
}

/** Adhésion d'un utilisateur à un projet, ou null. */
export async function findMembership(
  pool: Pool,
  userId: string,
  projectId: string,
): Promise<MemberRole | null> {
  const { rows } = await pool.query<{ role: MemberRole }>(
    "SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2",
    [projectId, userId],
  );
  return rows[0]?.role ?? null;
}

/**
 * Rôle effectif d'un utilisateur sur un projet : « owner » si propriétaire,
 * sinon l'adhésion, sinon null (aucun accès — confidentialité D16 : un projet
 * auquel on n'a pas accès est indistinguable d'un projet inexistant).
 */
export async function resolveProjectRole(
  pool: Pool,
  userId: string,
  projectId: string,
): Promise<ProjectRole | null> {
  const { rows } = await pool.query<{ owner_id: string }>(
    "SELECT owner_id FROM projects WHERE id = $1",
    [projectId],
  );
  const project = rows[0];
  if (!project) return null;
  if (project.owner_id === userId) return "owner";
  return findMembership(pool, userId, projectId);
}

/** Ajoute une adhésion ; la contrainte PRIMARY KEY tranche les doublons (23505). */
export async function addMember(
  pool: Pool,
  input: { projectId: string; userId: string; role: MemberRole },
): Promise<MemberRow> {
  const { rows } = await pool.query<MemberRow>(
    `INSERT INTO project_members (project_id, user_id, role)
     VALUES ($1, $2, $3)
     RETURNING user_id, role, created_at`,
    [input.projectId, input.userId, input.role],
  );
  const inserted = rows[0]!;
  const { rows: joined } = await pool.query<MemberRow>(
    `SELECT m.user_id, u.email, u.pseudo, m.role, m.created_at
       FROM project_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.project_id = $1 AND m.user_id = $2`,
    [input.projectId, input.userId],
  );
  void inserted;
  return joined[0]!;
}

/** Change le rôle d'une adhésion ; false si l'utilisateur n'est pas membre. */
export async function updateMemberRole(
  pool: Pool,
  projectId: string,
  userId: string,
  role: MemberRole,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE project_members SET role = $3 WHERE project_id = $1 AND user_id = $2",
    [projectId, userId, role],
  );
  return (rowCount ?? 0) > 0;
}

/** Retire une adhésion (quitter / être retiré) ; false si absent. */
export async function removeMember(pool: Pool, projectId: string, userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2",
    [projectId, userId],
  );
  return (rowCount ?? 0) > 0;
}

/** « Partagés avec moi » : projets dont l'utilisateur est membre, avec le
 *  pseudo du propriétaire et le nombre de documents actifs. */
export async function listSharedProjects(pool: Pool, userId: string): Promise<SharedProjectRow[]> {
  const { rows } = await pool.query<SharedProjectRow & { document_count: string }>(
    `SELECT p.id, p.name, p.owner_id, u.pseudo AS owner_pseudo,
            m.role, p.updated_at,
            (SELECT count(*)::text FROM documents d
              WHERE d.project_id = p.id AND d.deleted_at IS NULL) AS document_count
       FROM project_members m
       JOIN projects p ON p.id = m.project_id
       JOIN users u ON u.id = p.owner_id
      WHERE m.user_id = $1
      ORDER BY p.updated_at DESC, p.id DESC`,
    [userId],
  );
  return rows.map((row) => ({ ...row, document_count: Number(row.document_count) }));
}

/**
 * Cession de propriété (transaction) : le membre visé devient propriétaire,
 * son adhésion est supprimée, l'ancien propriétaire entre comme membre
 * « manage » (il garde la main sur le projet sans en être le propriétaire).
 * Retourne false si le projet ou l'adhésion visée est introuvable.
 */
export async function transferProject(
  pool: Pool,
  projectId: string,
  fromUserId: string,
  toUserId: string,
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ owner_id: string }>(
      "SELECT owner_id FROM projects WHERE id = $1 FOR UPDATE",
      [projectId],
    );
    const project = rows[0];
    if (!project || project.owner_id !== fromUserId) {
      await client.query("COMMIT");
      return false;
    }
    const membership = await client.query(
      "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2",
      [projectId, toUserId],
    );
    if ((membership.rowCount ?? 0) === 0) {
      await client.query("COMMIT");
      return false;
    }
    await client.query("UPDATE projects SET owner_id = $2, updated_at = now() WHERE id = $1", [
      projectId,
      toUserId,
    ]);
    await client.query("DELETE FROM project_members WHERE project_id = $1 AND user_id = $2", [
      projectId,
      toUserId,
    ]);
    await client.query(
      `INSERT INTO project_members (project_id, user_id, role)
       VALUES ($1, $2, 'manage')
       ON CONFLICT (project_id, user_id) DO UPDATE SET role = 'manage'`,
      [projectId, fromUserId],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}