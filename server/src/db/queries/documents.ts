/**
 * queries/documents.ts — documents (yjs_state source de vérité, D3).
 *
 * Pagination par curseur keyset (updated_at, id) — openapi `cursor`/`limit`.
 */

import type { Pool } from "pg";

export interface DocumentRow {
  id: string;
  owner_id: string;
  title: string;
  project_id: string | null;
  yjs_state: Buffer | null;
  content_md: string | null;
  latest_pdf_job_id: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  /** Rôle EFFECTIF de l'appelant sur ce document (`owner` implicite, sinon le
   *  rôle membre du projet) — renseigné seulement quand `userId` est fourni à
   *  `getDocument` (bug d'accès 2026-12-24 : un membre « write » voyait un
   *  document en lecture seule parce que le front comparait ownerId seul). */
  my_role?: string | null;
}

export interface DocumentMetaRow {
  id: string;
  title: string;
  updated_at: Date;
  owner_pseudo: string;
}

export interface ListOptions {
  q?: string;
  projectId?: string;
  cursor?: { t: Date; id: string } | null;
  limit: number;
}

export async function countActiveDocuments(pool: Pool, ownerId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM documents WHERE owner_id = $1 AND deleted_at IS NULL",
    [ownerId],
  );
  return Number(rows[0]!.n);
}

export async function createDocument(
  pool: Pool,
  input: { ownerId: string; title: string; projectId: string; yjsState: Buffer | null; contentMd: string | null },
): Promise<DocumentRow> {
  const { rows } = await pool.query<DocumentRow>(
    `INSERT INTO documents (owner_id, title, project_id, yjs_state, content_md)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, owner_id, title, project_id, yjs_state, content_md, latest_pdf_job_id,
               created_at, updated_at, deleted_at`,
    [input.ownerId, input.title, input.projectId, input.yjsState, input.contentMd],
  );
  return rows[0]!;
}

export async function listDocuments(pool: Pool, ownerId: string, opts: ListOptions): Promise<{ items: DocumentMetaRow[]; nextCursor: string | null }> {
  const params: unknown[] = [ownerId];
  // Visibles : les documents possédés + ceux des projets où l'utilisateur est
  // membre + ceux des projets qu'il POSSÈDE (bug 2026-12-24 : un document créé
  // par un membre dans le projet du propriétaire lui restait invisible — le
  // propriétaire n'est pas « membre » de son propre projet).
  let where =
    "d.deleted_at IS NULL AND (d.owner_id = $1 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = d.project_id AND m.user_id = $1) OR EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = $1 AND p.id = d.project_id))";
  if (opts.q) {
    params.push(`%${opts.q}%`);
    where += ` AND (d.title ILIKE $${params.length} OR d.content_md ILIKE $${params.length})`;
  }
  if (opts.projectId) {
    params.push(opts.projectId);
    where += ` AND d.project_id = $${params.length}`;
  }
  if (opts.cursor) {
    params.push(opts.cursor.t, opts.cursor.id);
    const t = params.length - 1;
    const id = params.length;
    where += ` AND (d.updated_at, d.id) < ($${t}::timestamptz, $${id}::uuid)`;
  }
  params.push(opts.limit + 1);
  const limitIdx = params.length;
  const { rows } = await pool.query<DocumentMetaRow>(
    `SELECT d.id, d.title, d.updated_at, u.pseudo AS owner_pseudo
       FROM documents d
       JOIN users u ON u.id = d.owner_id
      WHERE ${where}
      ORDER BY d.updated_at DESC, d.id DESC
      LIMIT $${limitIdx}`,
    params,
  );
  const items = rows.slice(0, opts.limit);
  const hasMore = rows.length > opts.limit;
  const last = items[items.length - 1];
  const nextCursor = hasMore && last
    ? Buffer.from(JSON.stringify({ t: last.updated_at.toISOString(), id: last.id })).toString("base64url")
    : null;
  return { items, nextCursor };
}

export function decodeCursor(cursor: string): { t: Date; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: string; id?: string };
    if (typeof parsed.t === "string" && typeof parsed.id === "string") {
      return { t: new Date(parsed.t), id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

/** Document non supprimé, avec le nombre de partages actifs DE SON PROJET
 *  (le partage porte sur le projet — décision D17) et, si `userId` est fourni,
 *  son rôle EFFECTIF (`my_role` : owner implicite ou rôle membre — bug
 *  d'accès 2026-12-24 : un membre « write » voyait le document en lecture
 *  seule parce que le front comparait `ownerId` seul). */
export async function getDocument(
  pool: Pool,
  id: string,
  userId?: string,
): Promise<(DocumentRow & { share_count: number }) | null> {
  const { rows } = await pool.query<DocumentRow & { share_count: string; my_role: string | null }>(
    `SELECT d.id, d.owner_id, d.title, d.project_id, d.yjs_state, d.content_md, d.latest_pdf_job_id,
            d.created_at, d.updated_at, d.deleted_at,
            (SELECT count(*)::text FROM shares s
              WHERE s.project_id = d.project_id AND s.revoked_at IS NULL) AS share_count,
            CASE
              WHEN $2::uuid IS NOT NULL AND (d.owner_id = $2::uuid OR p.owner_id = $2::uuid) THEN 'owner'
              WHEN m.role IS NOT NULL THEN m.role
              ELSE NULL
            END AS my_role
      FROM documents d
      LEFT JOIN projects p ON p.id = d.project_id
      LEFT JOIN project_members m
        ON m.project_id = d.project_id AND m.user_id = $2::uuid
     WHERE d.id = $1 AND d.deleted_at IS NULL`,
    [id, userId ?? null],
  );
  const row = rows[0];
  if (!row) return null;
  return { ...row, share_count: Number(row.share_count) };
}

/** Documents ACTIFS d'un projet, tri : modification décroissante (le premier
 *  élément est le document le plus récemment modifié — ouverture directe
 *  `/projects/:id` → `/doc/<dernier>`, décision D17). */
export async function listProjectDocuments(
  pool: Pool,
  projectId: string,
): Promise<Array<{ id: string; title: string; updated_at: Date }>> {
  const { rows } = await pool.query<{ id: string; title: string; updated_at: Date }>(
    `SELECT id, title, updated_at
       FROM documents
      WHERE project_id = $1 AND deleted_at IS NULL
      ORDER BY updated_at DESC, id DESC`,
    [projectId],
  );
  return rows;
}

export async function updateDocumentTitle(pool: Pool, id: string, title: string): Promise<DocumentRow | null> {
  const { rows } = await pool.query<DocumentRow>(
    `UPDATE documents SET title = $2, updated_at = now()
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id, owner_id, title, project_id, yjs_state, content_md, latest_pdf_job_id,
                created_at, updated_at, deleted_at`,
    [id, title],
  );
  return rows[0] ?? null;
}

/**
 * Met à jour titre ET/OU projet d'un document (PATCH — décision D16) : les
 * champs fournis uniquement, `updated_at` toujours rafraîchi (un déplacement
 * remonte le document en tête des listes).
 */
export async function updateDocumentFields(
  pool: Pool,
  id: string,
  fields: { title?: string; projectId?: string },
): Promise<DocumentRow | null> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  if (fields.title !== undefined) {
    params.push(fields.title);
    sets.push(`title = $${params.length}`);
  }
  if (fields.projectId !== undefined) {
    params.push(fields.projectId);
    sets.push(`project_id = $${params.length}`);
  }
  if (sets.length === 0) return getDocument(pool, id);
  const { rows } = await pool.query<DocumentRow>(
    `UPDATE documents SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING id, owner_id, title, project_id, yjs_state, content_md, latest_pdf_job_id,
                created_at, updated_at, deleted_at`,
    params,
  );
  return rows[0] ?? null;
}

/** Corbeille logicielle (30 j ; purge = tâche planifiée hors v1). */
export async function softDeleteDocument(pool: Pool, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE documents SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL",
    [id],
  );
  return (rowCount ?? 0) > 0;
}

/** Écriture du snapshot Y.Doc + dérivation content_md (même transaction). */
export async function storeDocumentState(
  pool: Pool,
  input: { documentId: string; yjsState: Buffer; contentMd: string },
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE documents
          SET yjs_state = $2, content_md = $3, updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL`,
      [input.documentId, input.yjsState, input.contentMd],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function setLatestPdfJob(pool: Pool, documentId: string, jobId: string): Promise<void> {
  await pool.query(
    "UPDATE documents SET latest_pdf_job_id = $2 WHERE id = $1",
    [documentId, jobId],
  );
}