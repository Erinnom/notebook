/**
 * queries/shares.ts — liens de partage (jetons hachés, D5) portés par le
 * PROJET (décision D17, migration 003) : un lien ouvre tous les documents du
 * projet, présents et à venir.
 */

import type { Pool } from "pg";

export type ShareRole = "read" | "write";

export interface ShareRow {
  id: string;
  project_id: string;
  created_by: string;
  role: ShareRole;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
  last_used_at: Date | null;
}

export interface ShareWithContext extends ShareRow {
  project_name: string;
  project_owner_id: string;
}

const SHARE_COLUMNS =
  "id, project_id, created_by, role, expires_at, revoked_at, created_at, last_used_at";

export async function countShares(pool: Pool, projectId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM shares WHERE project_id = $1",
    [projectId],
  );
  return Number(rows[0]!.n);
}

export async function createShare(
  pool: Pool,
  input: { projectId: string; createdBy: string; tokenHash: Buffer; role: ShareRole; expiresAt: Date | null },
): Promise<ShareRow> {
  const { rows } = await pool.query<ShareRow>(
    `INSERT INTO shares (project_id, created_by, token_hash, role, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${SHARE_COLUMNS}`,
    [input.projectId, input.createdBy, input.tokenHash, input.role, input.expiresAt],
  );
  return rows[0]!;
}

export async function listShares(pool: Pool, projectId: string): Promise<ShareRow[]> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT ${SHARE_COLUMNS}
       FROM shares
      WHERE project_id = $1
      ORDER BY created_at DESC`,
    [projectId],
  );
  return rows;
}

/** Partage porté par un jeton, avec le contexte du projet (résolution invité). */
export async function findShareByTokenHash(pool: Pool, tokenHash: Buffer): Promise<ShareWithContext | null> {
  const { rows } = await pool.query<ShareWithContext>(
    `SELECT s.id, s.project_id, s.created_by, s.role, s.expires_at, s.revoked_at,
            s.created_at, s.last_used_at,
            p.name AS project_name, p.owner_id AS project_owner_id
       FROM shares s
       JOIN projects p ON p.id = s.project_id
      WHERE s.token_hash = $1`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function findShareById(pool: Pool, id: string): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT ${SHARE_COLUMNS} FROM shares WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Partage actif (non révoqué, non expiré) DONNANT ACCÈS à un document : le
 * partage porte sur le projet du document (D17). Utilisé par
 * l'authentification WS « utilisateur avec lien » (protocole WS §3).
 */
export async function findActiveShareForDocument(pool: Pool, documentId: string): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT s.id, s.project_id, s.created_by, s.role, s.expires_at, s.revoked_at,
            s.created_at, s.last_used_at
       FROM shares s
       JOIN documents d ON d.id = $1
      WHERE s.project_id = d.project_id
        AND s.revoked_at IS NULL
        AND (s.expires_at IS NULL OR s.expires_at > now())
      ORDER BY s.created_at DESC
      LIMIT 1`,
    [documentId],
  );
  return rows[0] ?? null;
}

/**
 * Partage ACTIF (non révoqué, non expiré) portant sur le projet du document
 * donné — garde des capacités invité (assets, rendu). `null` si le jeton est
 * inconnu/révoqué/expiré OU si le document est hors du projet partagé.
 */
export async function findActiveShareForTokenAndDocument(
  pool: Pool,
  hash: Buffer,
  documentId: string,
): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `SELECT s.id, s.project_id, s.created_by, s.role, s.expires_at, s.revoked_at,
            s.created_at, s.last_used_at
       FROM shares s
       JOIN documents d ON d.id = $2
      WHERE s.token_hash = $1
        AND s.project_id = d.project_id
        AND s.revoked_at IS NULL
        AND (s.expires_at IS NULL OR s.expires_at > now())
      LIMIT 1`,
    [hash, documentId],
  );
  return rows[0] ?? null;
}

/** Révocation immédiate (idempotente : ne rapporte que la première). */
export async function revokeShare(pool: Pool, id: string): Promise<ShareRow | null> {
  const { rows } = await pool.query<ShareRow>(
    `UPDATE shares SET revoked_at = now()
      WHERE id = $1 AND revoked_at IS NULL
      RETURNING ${SHARE_COLUMNS}`,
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