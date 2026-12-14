/**
 * index.ts — entrée BullMQ du worker (Phase 2).
 *
 * contracts/render-job.md §1 : le worker CONSOMME la file « render », exécute
 * le pipeline `renderJob` (§4) et RETOURNE le RenderResult (§3) — il n'écrit
 * jamais en base (la persistance `render_jobs` est du côté server, via les
 * événements BullMQ) et ne connaît aucun secret.
 *
 * - Concurrence : WORKER_CONCURRENCY (défaut 2, docker-compose).
 * - `attempts: 1` est posé par le producteur : le worker ne rejoue pas un
 *   contenu hostile en boucle.
 * - Moteur LaTeX détecté une fois puis réutilisé entre les tâches.
 * - SIGTERM/SIGINT : arrêt gracieux (fin des tâches actives, fermeture Redis).
 *
 * Importé par infra/worker-entry.mjs (conteneur) dès `dist/src/index.js`.
 */

import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadEnv } from "./env.js";
import { detectEngine, renderJob, type LatexEngine } from "./render.js";
import type { RenderJob, RenderResult } from "./types.js";

const env = loadEnv();
const redisUrl = env.redisUrl ?? "redis://localhost:6379";

/** minAge 0 : les tâches sont produites avec jobId explicite (corrélation
 *  `render_jobs.id`) ; aucune déduplication côté worker. */
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });

let enginePromise: Promise<LatexEngine> | null = null;
function getEngine(): Promise<LatexEngine> {
  enginePromise ??= detectEngine(env);
  return enginePromise;
}

/** Validation minimale du payload `RenderJob` (§2) — file interne, le
 *  producteur est de confiance, mais un payload mutilé doit échouer proprement. */
function assertRenderJob(job: RenderJob): void {
  if (typeof job.jobId !== "string" || job.jobId.length === 0) throw new Error("RenderJob.jobId requis");
  if (typeof job.documentId !== "string" || job.documentId.length === 0) {
    throw new Error("RenderJob.documentId requis");
  }
  if (job.format !== "pdf" && job.format !== "html") throw new Error(`RenderJob.format invalide : ${String(job.format)}`);
  if (typeof job.markdown !== "string") throw new Error("RenderJob.markdown requis");
  if (!Array.isArray(job.assets)) throw new Error("RenderJob.assets doit être un tableau");
  if (!job.limits || typeof job.limits.timeoutMs !== "number") throw new Error("RenderJob.limits incomplets");
}

const worker = new Worker<RenderJob, RenderResult>(
  "render",
  async (job) => {
    assertRenderJob(job.data);
    const engine = await getEngine();
    // renderJob ne lève jamais : il retourne un RenderResult (status done|failed).
    return renderJob(job.data, { env, engine });
  },
  {
    connection,
    concurrency: env.workerConcurrency,
  },
);

worker.on("ready", () => {
  console.log(`[worker] BullMQ prêt — file « render », concurrence ${env.workerConcurrency}`);
});

worker.on("completed", (job, result) => {
  console.log(`[worker] tâche ${job.id} terminée (${result.status})`);
});

worker.on("failed", (job, error) => {
  // Ne retrousse jamais le payload entier : jobId + message suffit.
  console.error(`[worker] tâche ${job?.id ?? "?"} en échec : ${error.message}`);
});

worker.on("error", (error) => {
  console.error("[worker] erreur :", error.message);
});

/* ------------------------------------------------------------ arrêt gracieux */

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${signal} — arrêt gracieux`);
  try {
    // Attend la fin des tâches actives, puis ferme la connexion Redis.
    await worker.close();
    await connection.quit().catch(() => undefined);
  } catch (error) {
    console.error("[worker] erreur à l'arrêt :", error);
  }
  process.exit(0);
}

process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
