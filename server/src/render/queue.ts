/**
 * render/queue.ts — producteur BullMQ (file « render », contrat render-job.md).
 *
 * - `render_jobs.id` == jobId BullMQ (corrélation directe).
 * - Anti-double-rendu : tâche `queued|running` identique → réutilisation.
 * - Priorités : 1 = HTML (haute), 2 = PDF fidèle (BullMQ : priorités basses d'abord).
 * - `attempts: 1` (un contenu hostile ne doit pas être rejoué en boucle).
 * - Images distantes : résolues par le server avant l'enqueue (le worker n'a
 *   pas de réseau) — render/remote-images.ts, décision D15.
 * - Persistance des statuts via les événements `active/completed/failed`
 *   (le worker n'écrit jamais en base — render-job.md §1).
 */

import { Queue, QueueEvents, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import type { Pool } from "pg";
import type { Config } from "../config.js";
import type { AppDeps } from "../deps.js";
import { sha256, sha256Hex, uuid } from "../lib/ids.js";
import { truncateError } from "../lib/sanitize.js";
import { listAssetManifest } from "../db/queries/assets.js";
import { setLatestPdfJob } from "../db/queries/documents.js";
import { resolveRemoteImages } from "./remote-images.js";
import {
  findActiveDuplicate,
  findRenderJobById,
  insertRenderJob,
  markDone,
  markFailed,
  markRunning,
} from "../db/queries/renderJobs.js";

export const RENDER_QUEUE = "render";

/** Payload `RenderJob` (miroir local de worker/src/types.ts — contrat §2). */
export interface RenderJobPayload {
  jobId: string;
  documentId: string;
  format: "pdf" | "html";
  priority: number;
  markdown: string;
  sourceHash: string;
  assets: Array<{ id: string; relPath: string; mime: string; byteSize: number }>;
  requestedBy: { kind: "user"; id: string } | { kind: "guest"; shareId: string } | null;
  limits: { timeoutMs: number; maxInputBytes: number; maxPages: number; maxOutputBytes: number };
  createdAt: string;
}

export interface EnqueueInput {
  documentId: string;
  format: "html" | "pdf";
  markdown: string;
  requestedBy: { kind: "user"; id: string } | { kind: "guest"; shareId: string } | null;
}

export interface EnqueueResult {
  jobId: string;
  status: "queued" | "running";
  reused: boolean;
}

export function createRenderQueue(redisUrl: string): {
  queue: Queue;
  queueEvents: QueueEvents;
  connection: Redis;
} {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(RENDER_QUEUE, { connection });
  const queueEvents = new QueueEvents(RENDER_QUEUE, { connection: connection.duplicate() });
  return { queue, queueEvents, connection };
}

/**
 * Enfile une tâche de rendu (ou réutilise la tâche identique en file).
 * Retourne `{ jobId, status, reused }` — contrat `RenderAccepted`.
 *
 * Les images distantes du markdown sont résolues par le SERVER avant
 * l'insertion du job (téléchargement borné + SSRF, render/remote-images.ts)
 * : le markdown DU JOB est réécrit en `asset:<id>` (le markdown fourni par
 * le client, et donc `sourceHash`, reste inchangé).
 */
export async function enqueueRender(deps: AppDeps, input: EnqueueInput): Promise<EnqueueResult> {
  const { pool, queue, config } = deps;
  const sourceHash = sha256(input.markdown);

  const duplicate = await findActiveDuplicate(pool, input.documentId, sourceHash, input.format);
  if (duplicate) {
    // findActiveDuplicate ne sélectionne que des tâches queued|running.
    return {
      jobId: duplicate.id,
      status: duplicate.status as "queued" | "running",
      reused: true,
    };
  }

  // Images distantes → assets + réécriture du markdown du job. Ne fait
  // jamais échouer l'enqueue (markdown inchangé en cas d'imprévu).
  const jobMarkdown = await resolveRemoteImages(deps, input.documentId, input.markdown);

  const jobId = uuid();
  await insertRenderJob(pool, {
    id: jobId,
    documentId: input.documentId,
    requestedByUserId: input.requestedBy?.kind === "user" ? input.requestedBy.id : null,
    format: input.format,
    sourceHash,
  });

  const assets = await listAssetManifest(pool, input.documentId);
  const payload: RenderJobPayload = {
    jobId,
    documentId: input.documentId,
    format: input.format,
    priority: input.format === "html" ? 1 : 2,
    markdown: jobMarkdown,
    sourceHash: sha256Hex(input.markdown),
    assets,
    requestedBy: input.requestedBy,
    limits: {
      timeoutMs: config.RENDER_TIMEOUT_MS,
      maxInputBytes: config.RENDER_MAX_INPUT_BYTES,
      maxPages: config.RENDER_MAX_PAGES,
      maxOutputBytes: config.RENDER_MAX_OUTPUT_BYTES,
    },
    createdAt: new Date().toISOString(),
  };

  const jobOptions: JobsOptions = {
    jobId,
    priority: input.format === "html" ? 1 : 2,
    attempts: 1,
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600, count: 1000 },
  };
  await queue.add(RENDER_QUEUE, payload, jobOptions);

  return { jobId, status: "queued", reused: false };
}

/**
 * Persistance `render_jobs` via les événements BullMQ (data-model §2.5).
 * Retourne une fonction d'arrêt des écouteurs.
 */
export function startRenderPersistence(queueEvents: QueueEvents, pool: Pool, config: Config): () => void {
  void config;

  const onActive = ({ jobId }: { jobId: string }): void => {
    markRunning(pool, jobId).catch(() => undefined);
  };

  const onCompleted = ({ jobId, returnvalue }: { jobId: string; returnvalue: unknown }): void => {
    (async () => {
      const job = await findRenderJobById(pool, jobId);
      if (!job) return;
      const result = returnvalue as {
        status?: string;
        resultPath?: string | null;
        timingsMs?: unknown;
        pageCount?: number | null;
        error?: string | null;
      } | null;
      if (result?.status === "done") {
        await markDone(pool, jobId, {
          resultPath: result.resultPath ?? null,
          timingsMs: result.timingsMs ?? {},
          pageCount: result.pageCount ?? null,
        });
        if (job.format === "pdf") await setLatestPdfJob(pool, job.document_id, jobId);
      } else {
        // Le worker renvoie un RenderResult même en échec (status:"failed").
        await markFailed(pool, jobId, truncateError(result?.error ?? "échec de rendu inconnu"));
      }
    })().catch(() => undefined);
  };

  const onFailed = ({ jobId, failedReason }: { jobId: string; failedReason: string }): void => {
    markFailed(pool, jobId, truncateError(failedReason)).catch(() => undefined);
  };

  queueEvents.on("active", onActive);
  queueEvents.on("completed", onCompleted);
  queueEvents.on("failed", onFailed);

  return () => {
    queueEvents.off("active", onActive);
    queueEvents.off("completed", onCompleted);
    queueEvents.off("failed", onFailed);
  };
}