/**
 * queries/users.ts — comptes utilisateurs (SQL paramétré).
 *
 * D24 : `is_admin` (le premier compte créé est l'administrateur) ;
 * D25 : `password_hash` NULLABLE (comptes créés par SSO).
 */

import type { Pool } from "pg";

export interface UserRow {
  id: string;
  email: string;
  pseudo: string;
  is_admin: boolean;
  created_at: Date;
}

const USER_COLUMNS = "id, email, pseudo, is_admin, created_at";

export async function createUser(
  pool: Pool,
  input: { email: string; passwordHash: string | null; pseudo: string; isAdmin?: boolean },
): Promise<UserRow> {
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (email, password_hash, pseudo, is_admin)
     VALUES ($1, $2, $3, $4)
     RETURNING ${USER_COLUMNS}`,
    [input.email, input.passwordHash, input.pseudo, input.isAdmin ?? false],
  );
  return rows[0]!;
}

export async function findUserByEmail(pool: Pool, email: string): Promise<(UserRow & { password_hash: string | null }) | null> {
  const { rows } = await pool.query<UserRow & { password_hash: string | null }>(
    `SELECT ${USER_COLUMNS}, password_hash
       FROM users
      WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(pool: Pool, id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Nombre total de comptes (détection « instance vide » — assistant /launchpad). */
export async function countUsers(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM users");
  return Number(rows[0]!.n);
}

/** Tous les comptes (panneau d'administration), tri création croissant. */
export async function listUsers(pool: Pool): Promise<UserRow[]> {
  const { rows } = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users ORDER BY created_at ASC, id ASC`,
  );
  return rows;
}

/** Nombre d'administrateurs (garde « dernier admin » à la suppression). */
export async function countAdmins(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM users WHERE is_admin",
  );
  return Number(rows[0]!.n);
}

/**
 * Supprime un compte : ses projets (FK CASCADE), documents, assets, jobs de
 * rendu et adhésions suivent. Retourne les ids des documents supprimés (purge
 * best-effort des dossiers d'images côté route) ou null si absent.
 */
export async function deleteUser(pool: Pool, id: string): Promise<{ documentIds: string[] } | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE id = $1 FOR UPDATE",
      [id],
    );
    if (!rows[0]) {
      await client.query("COMMIT");
      return null;
    }
    const docs = await client.query<{ id: string }>(
      "SELECT id FROM documents WHERE owner_id = $1",
      [id],
    );
    await client.query("DELETE FROM users WHERE id = $1", [id]);
    await client.query("COMMIT");
    return { documentIds: docs.rows.map((r) => r.id) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface UserSearchHit {
  id: string;
  email: string;
  pseudo: string;
}

/**
 * Recherche d'utilisateurs par pseudo OU email (typeahead d'ajout de membre,
 * décision utilisateur 2026-12-22). Longueurs minimum/gabarit contrôlés par
 * la route ; joker `%`/`_`/`\` du motif échappés ; borné à `limit`, tri
 * pseudo croissant (résultats stables). Seuls id/email/pseudo sont projetés —
 * aucun autre champ (mot de passe, admin, dates) ne fuite.
 */
export async function searchUsers(pool: Pool, query: string, limit = 10): Promise<UserSearchHit[]> {
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { rows } = await pool.query<UserSearchHit>(
    `SELECT id, email, pseudo
       FROM users
      WHERE pseudo ILIKE $1 OR email ILIKE $1
      ORDER BY pseudo ASC, email ASC
      LIMIT $2`,
    [pattern, limit],
  );
  return rows;
}

/** (Ré)initialise le mot de passe local (panneau d'administration, D24). */
export async function setUserPasswordHash(pool: Pool, id: string, passwordHash: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1",
    [id, passwordHash],
  );
  return (rowCount ?? 0) > 0;
}