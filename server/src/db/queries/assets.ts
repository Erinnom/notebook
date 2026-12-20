/**
 * queries/assets.ts — images téléversées (data-model §2.4).
 *
 * `storage_path` = `uploads/<document_id>/<asset_id>.<ext>` (déterministe,
 * aucune part du nom d'origine dans le chemin).
 */

import type { Pool } from "pg";

export interface AssetRow {
  id: string;
  document_id: string;
  filename: string;
  mime: string;
  byte_size: number;
  sha256: Buffer;
  storage_path: string;
  created_at: Date;
}

export async function countAssets(pool: Pool, documentId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM assets WHERE document_id = $1",
    [documentId],
  );
  return Number(rows[0]!.n);
}

export async function createAsset(
  pool: Pool,
  input: {
    /** id explicite (assets distants : id déterministe, render/remote-images.ts) ;
     *  absent → gen_random_uuid() (upload). */
    id?: string;
    documentId: string;
    filename: string;
    mime: string;
    byteSize: number;
    sha256: Buffer;
    storagePath: string;
  },
): Promise<AssetRow> {
  const { rows } = await pool.query<AssetRow>(
    `INSERT INTO assets (id, document_id, filename, mime, byte_size, sha256, storage_path)
     VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7)
     RETURNING id, document_id, filename, mime, byte_size, sha256, storage_path, created_at`,
    [input.id ?? null, input.documentId, input.filename, input.mime, input.byteSize, input.sha256, input.storagePath],
  );
  return rows[0]!;
}

/** Asset par id ET document (cache des images distantes : même URL → même id
 *  déterministe ; le scope document empêche la fuite inter-documents). */
export async function findAssetByIdAndDocument(
  pool: Pool,
  id: string,
  documentId: string,
): Promise<AssetRow | null> {
  const { rows } = await pool.query<AssetRow>(
    `SELECT id, document_id, filename, mime, byte_size, sha256, storage_path, created_at
       FROM assets WHERE id = $1 AND document_id = $2`,
    [id, documentId],
  );
  return rows[0] ?? null;
}

export async function findAssetById(pool: Pool, id: string): Promise<AssetRow | null> {
  const { rows } = await pool.query<AssetRow>(
    `SELECT id, document_id, filename, mime, byte_size, sha256, storage_path, created_at
       FROM assets WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Images d'un document, tri stable (création croissante, puis id) —
 *  arborescence latérale du SPA (`GET /api/documents/:id/assets`). */
export async function listAssetsByDocument(pool: Pool, documentId: string): Promise<AssetRow[]> {
  const { rows } = await pool.query<AssetRow>(
    `SELECT id, document_id, filename, mime, byte_size, sha256, storage_path, created_at
       FROM assets WHERE document_id = $1
      ORDER BY created_at ASC, id ASC`,
    [documentId],
  );
  return rows;
}

/** Renommage d'une image : seul le nom d'AFFICHAGE change — les références
 *  markdown (`asset:<id>`) et le chemin de stockage sont attachés à l'id. */
export async function renameAsset(
  pool: Pool,
  id: string,
  documentId: string,
  filename: string,
): Promise<AssetRow | null> {
  const { rows } = await pool.query<AssetRow>(
    `UPDATE assets SET filename = $3
      WHERE id = $1 AND document_id = $2
      RETURNING id, document_id, filename, mime, byte_size, sha256, storage_path, created_at`,
    [id, documentId, filename],
  );
  return rows[0] ?? null;
}

/** Suppression d'une image : retourne la ligne purgée (le fichier est
 *  effacé best-effort par la route, comme la cascade projet). */
export async function deleteAsset(pool: Pool, id: string, documentId: string): Promise<AssetRow | null> {
  const { rows } = await pool.query<AssetRow>(
    `DELETE FROM assets WHERE id = $1 AND document_id = $2
     RETURNING id, document_id, filename, mime, byte_size, sha256, storage_path, created_at`,
    [id, documentId],
  );
  return rows[0] ?? null;
}

/** Manifeste pour le payload RenderJob (`relPath` relatif à UPLOADS_DIR). */
export async function listAssetManifest(pool: Pool, documentId: string): Promise<Array<{ id: string; relPath: string; mime: string; byteSize: number }>> {
  const { rows } = await pool.query<{ id: string; storage_path: string; mime: string; byte_size: string }>(
    "SELECT id, storage_path, mime, byte_size::text FROM assets WHERE document_id = $1 ORDER BY created_at",
    [documentId],
  );
  return rows.map((r) => ({
    id: r.id,
    relPath: r.storage_path.replace(/^uploads\//, ""),
    mime: r.mime,
    byteSize: Number(r.byte_size),
  }));
}