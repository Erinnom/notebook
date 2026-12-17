/**
 * queries/renderJobs.ts — tâches de rendu (render-job.md).
 *
 * `id` == jobId BullMQ. Le worker n'écrit jamais en base : le server persiste
 * via les événements BullMQ (`completed`/`failed`/`active`).
 */

import type { Pool } from "pg";

export type RenderFormat = "html" | "pdf";
export type RenderJobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface RenderJobRow {
  id: string;
  document_id: string;
  requested_by: string | null;
  format: RenderFormat;
  status: RenderJobStatus;
  source_hash: Buffer;
  result_path: string | null;
  error: string | null;
  timings_ms: { pandoc?: number; latex?: number; total?: number } | null;
  page_count: number | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

const COLUMNS = `id, document_id, requested_by, format, status, source_hash, result_path,
                 error, timings_ms, page_count, created_at, started_at, finished_at`;

export async function insertRenderJob(
  pool: Pool,
  input: { id: string; documentId: string; requestedByUserId: string | null; format: RenderFormat; sourceHash: Buffer },
): Promise<RenderJobRow> {
  const { rows } = await pool.query<RenderJobRow>(
    `INSERT INTO render_jobs (id, document_id, requested_by, format, source_hash)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${COLUMNS}`,
    [input.id, input.documentId, input.requestedByUserId, input.format, input.sourceHash],
  );
  return rows[0]!;
}

/** Anti-double-rendu : tâche identique déjà en file (data-model §2.5). */
export async function findActiveDuplicate(
  pool: Pool,
  documentId: string,
  sourceHash: Buffer,
  format: RenderFormat,
): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    `SELECT ${COLUMNS}
       FROM render_jobs
      WHERE document_id = $1 AND source_hash = $2 AND format = $3
        AND status IN ('queued', 'running')
      ORDER BY created_at DESC
      LIMIT 1`,
    [documentId, sourceHash, format],
  );
  return rows[0] ?? null;
}

export async function findRenderJobById(pool: Pool, id: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    `SELECT ${COLUMNS} FROM render_jobs WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Tâche de rendu dont le document appartient au projet donné (capacités
 *  invité — décision D17 : le partage porte sur le projet). */
export async function findRenderJobForProject(
  pool: Pool,
  id: string,
  projectId: string,
): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    `SELECT j.id, j.document_id, j.requested_by, j.format, j.status, j.source_hash,
            j.result_path, j.error, j.timings_ms, j.page_count, j.created_at,
            j.started_at, j.finished_at
       FROM render_jobs j
       JOIN documents d ON d.id = j.document_id
      WHERE j.id = $1 AND d.project_id = $2`,
    [id, projectId],
  );
  return rows[0] ?? null;
}

export async function markRunning(pool: Pool, id: string): Promise<void> {
  await pool.query(
    `UPDATE render_jobs SET status = 'running', started_at = now()
      WHERE id = $1 AND status = 'queued'`,
    [id],
  );
}

export async function markDone(
  pool: Pool,
  id: string,
  result: { resultPath: string | null; timingsMs: unknown; pageCount: number | null },
): Promise<void> {
  await pool.query(
    `UPDATE render_jobs
        SET status = 'done', result_path = $2, timings_ms = $3::jsonb,
            page_count = $4, finished_at = now(), error = NULL
      WHERE id = $1`,
    [id, result.resultPath, JSON.stringify(result.timingsMs ?? {}), result.pageCount],
  );
}

export async function markFailed(pool: Pool, id: string, error: string): Promise<void> {
  await pool.query(
    `UPDATE render_jobs
        SET status = 'failed', error = $2, finished_at = now()
      WHERE id = $1`,
    [id, error],
  );
}

/** Dernier PDF terminé d'un document (export.pdf). */
export async function findLatestDonePdf(pool: Pool, documentId: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    `SELECT ${COLUMNS}
       FROM render_jobs
      WHERE document_id = $1 AND format = 'pdf' AND status = 'done'
      ORDER BY created_at DESC
      LIMIT 1`,
    [documentId],
  );
  return rows[0] ?? null;
}

/** Tâche PDF en cours (queued|running) — export.pdf répond 409. */
export async function findActivePdf(pool: Pool, documentId: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    `SELECT ${COLUMNS}
       FROM render_jobs
      WHERE document_id = $1 AND format = 'pdf' AND status IN ('queued', 'running')
      ORDER BY created_at DESC
      LIMIT 1`,
    [documentId],
  );
  return rows[0] ?? null;
}