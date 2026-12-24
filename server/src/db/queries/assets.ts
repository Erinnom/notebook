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

/** Images du PROJET du document (document ouvert + documents frères du même
 *  projet — bug 2026-12-24 : « impossibilité de faire référence à un asset
 *  dans un autre document »). Un document sans projet ne voit que ses propres
 *  images. Tri stable (création croissante, puis id). */
export async function listProjectAssets(pool: Pool, documentId: string): Promise<AssetRow[]> {
  const { rows } = await pool.query<AssetRow>(
    `SELECT id, document_id, filename, mime, byte_size, sha256, storage_path, created_at
       FROM assets
      WHERE document_id = $1
         OR document_id IN (
              SELECT d.id FROM documents d
               WHERE d.project_id IS NOT NULL
                 AND d.project_id = (SELECT project_id FROM documents WHERE id = $1)
           )
      ORDER BY created_at ASC, id ASC`,
    [documentId],
  );
  return rows;
}

/** Deux documents partagent-ils le même projet (et sont-ils tous deux actifs) ?
 *  Autorise renommage/suppression d'une image frère depuis la route d'un autre
 *  document du même projet. */
export async function sameProject(pool: Pool, documentId: string, otherDocumentId: string): Promise<boolean> {
  const { rows } = await pool.query<{ ok: string }>(
    `SELECT '1'::text AS ok
       FROM documents da
       JOIN documents db ON db.project_id = da.project_id
      WHERE da.id = $1 AND db.id = $2
        AND da.project_id IS NOT NULL
        AND da.deleted_at IS NULL AND db.deleted_at IS NULL
      LIMIT 1`,
    [documentId, otherDocumentId],
  );
  return rows.length > 0;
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

/** Manifeste pour le payload RenderJob (`relPath` relatif à UPLOADS_DIR) —
 *  périmètre PROJET (bug 2026-12-24) : les `asset:<id>` référencés depuis un
 *  document vers une image d'un document frère du même projet résolvent aussi
 *  (le worker n'a pas de réseau — tout doit tenir dans le payload). */
export async function listAssetManifest(pool: Pool, documentId: string): Promise<Array<{ id: string; relPath: string; mime: string; byteSize: number }>> {
  const rows = await listProjectAssets(pool, documentId);
  return rows.map((r) => ({
    id: r.id,
    relPath: r.storage_path.replace(/^uploads\//, ""),
    mime: r.mime,
    byteSize: r.byte_size,
  }));
}