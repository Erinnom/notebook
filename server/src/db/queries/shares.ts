/**
 * queries/shares.ts — liens de partage (jetons hachés, D5).
 */

import type { Pool } from "pg";

export type ShareRole = "read" | "write";

export interface ShareRow {
  id: string;
  document_id: string;
  created_by: string;
  role: ShareRole;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
  last_used_at: Date | null;
}

export interface ShareWithContext extends ShareRow {
  doc_title: string;
  doc_owner_id: string;
  doc_deleted: boolean;
}

export async function countShares(pool: Pool, documentId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM shares WHERE document_id = $1",
    [documentId],
  );
  return Number(rows[0]!.n);
}

export async function createShare(
  pool: Pool,
  input: { documentId: string; createdBy: string; tokenHash: Buffer; role: ShareRole; expiresAt: Date | null },
): Promise<ShareRow> {
  const { rows } = await pool.query<ShareRow>(
    `INSERT INTO shares (document_id, created_by, token_hash, role, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, document_id, created_by, role, expires_at, revoked_at, created_at, last_used_at`,
    [input.documentId, input.createdBy, input.tokenHash, input.role, input.expiresAt],
  );
  return rows[0]!;
}

export async function listShares(pool: Pool, documentId: string): Promise<ShareRow[]> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT id, document_id, created_by, role, expires_at, revoked_at, created_at, last_used_at
       FROM shares
      WHERE document_id = $1
      ORDER BY created_at DESC`,
    [documentId],
  );
  return rows;
}

export async function findShareByTokenHash(pool: Pool, tokenHash: Buffer): Promise<ShareWithContext | null> {
  const { rows } = await pool.query<ShareWithContext>(
    `SELECT s.id, s.document_id, s.created_by, s.role, s.expires_at, s.revoked_at,
            s.created_at, s.last_used_at,
            d.title AS doc_title, d.owner_id AS doc_owner_id, (d.deleted_at IS NOT NULL) AS doc_deleted
       FROM shares s
       JOIN documents d ON d.id = s.document_id
      WHERE s.token_hash = $1`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function findShareById(pool: Pool, id: string): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT id, document_id, created_by, role, expires_at, revoked_at, created_at, last_used_at
       FROM shares WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Partage actif (non révoqué, non expiré) pour un document — utilisé par
 *  l'authentification WS « utilisateur avec lien » (protocole WS §3). */
export async function findActiveShareForDocument(pool: Pool, documentId: string): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT id, document_id, created_by, role, expires_at, revoked_at, created_at, last_used_at
       FROM shares
      WHERE document_id = $1
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
      ORDER BY created_at DESC
      LIMIT 1`,
    [documentId],
  );
  return rows[0] ?? null;
}

/** Révocation immédiate (idempotente : ne rapporte que la première). */
export async function revokeShare(pool: Pool, id: string): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `UPDATE shares SET revoked_at = now()
      WHERE id = $1 AND revoked_at IS NULL
      RETURNING id, document_id, created_by, role, expires_at, revoked_at, created_at, last_used_at`,
    [id],
  );
  return rows[0] ?? null;
}

/** `last_used_at` au plus 1×/minute par partage (data-model §2.3). */
export async function touchShareLastUsed(pool: Pool, id: string): Promise<void> {
  await pool.query(
    `UPDATE shares SET last_used_at = now()
      WHERE id = $1
        AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
    [id],
  );
}

/** Relecture légère pour la révocation à chaud (WS beforeHandleMessage). */
export async function shareValidity(pool: Pool, id: string): Promise<{ revoked: boolean; expired: boolean }> {
  const { rows } = await pool.query<{ revoked_at: Date | null; expires_at: Date | null }>(
    "SELECT revoked_at, expires_at FROM shares WHERE id = $1",
    [id],
  );
  const row = rows[0];
  if (!row) return { revoked: true, expired: true };
  return {
    revoked: row.revoked_at !== null,
    expired: row.expires_at !== null && row.expires_at.getTime() <= Date.now(),
  };
}