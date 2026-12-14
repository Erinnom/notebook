/**
 * queries/users.ts — comptes utilisateurs (SQL paramétré).
 */

import type { Pool } from "pg";

export interface UserRow {
  id: string;
  email: string;
  pseudo: string;
  created_at: Date;
}

export async function createUser(
  pool: Pool,
  input: { email: string; passwordHash: string; pseudo: string },
): Promise<UserRow> {
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (email, password_hash, pseudo)
     VALUES ($1, $2, $3)
     RETURNING id, email, pseudo, created_at`,
    [input.email, input.passwordHash, input.pseudo],
  );
  return rows[0]!;
}

export async function findUserByEmail(pool: Pool, email: string): Promise<(UserRow & { password_hash: string }) | null> {
  const { rows } = await pool.query<UserRow & { password_hash: string }>(
    `SELECT id, email, pseudo, created_at, password_hash
       FROM users
      WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findUserById(pool: Pool, id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>(
    `SELECT id, email, pseudo, created_at FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}