/**
 * queries/sessions.ts — sessions opaques hachées (D4).
 *
 * `token_hash` = SHA-256 du jeton cookie. Expiration glissante repoussée à
 * l'usage, au plus une fois par heure par session (data-model §2.1).
 */

import type { Pool } from "pg";

export interface SessionRow {
  id: string;
  user_id: string;
  expires_at: Date;
}

export interface AuthenticatedSession extends SessionRow {
  email: string;
  pseudo: string;
  is_admin: boolean;
}

export async function createSession(
  pool: Pool,
  input: { userId: string; tokenHash: Buffer; ttlSec: number; ip?: string | null; userAgent?: string | null },
): Promise<SessionRow> {
  const { rows } = await pool.query<SessionRow>(
    `INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5)
     RETURNING id, user_id, expires_at`,
    [input.userId, input.tokenHash, input.ttlSec, input.ip ?? null, input.userAgent ?? null],
  );
  return rows[0]!;
}

/** Session valide (non expirée) jointe à l'utilisateur, ou null. */
export async function findActiveSession(pool: Pool, tokenHash: Buffer): Promise<AuthenticatedSession | null> {
  const { rows } = await pool.query<AuthenticatedSession>(
    `SELECT s.id, s.user_id, s.expires_at, u.email, u.pseudo, u.is_admin
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > now()`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

/**
 * Expiration glissante : repousse `expires_at` à_ttlSec, mais seulement si
 * l'il reste moins de (ttl - 3600) s — au plus une écriture par heure.
 */
export async function touchSession(pool: Pool, sessionId: string, ttlSec: number): Promise<void> {
  await pool.query(
    `UPDATE sessions
        SET expires_at = now() + make_interval(secs => $2)
      WHERE id = $1
        AND expires_at < now() + make_interval(secs => $2 - 3600)`,
    [sessionId, ttlSec],
  );
}

export async function deleteSessionByHash(pool: Pool, tokenHash: Buffer): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
}

export async function deleteSessionsByUser(pool: Pool, userId: string): Promise<void> {
  await pool.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}