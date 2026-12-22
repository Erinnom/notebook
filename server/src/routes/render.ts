/**
 * routes/render.ts — rendu utilisateur (openapi : renderDocument,
 * renderStatus) + route auxiliaire `…/result` référencée par
 * `RenderStatus.resultUrl` (gap du contrat — voir REPORT-phase2.md).
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireDocumentAccess, requireUser, routeParams } from "../lib/guard.js";
import { conflict, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { findRenderJobById } from "../db/queries/renderJobs.js";
import { enqueueRender } from "../render/queue.js";
import { readResultFile } from "../render/results.js";

const RenderBody = z.object({
  format: z.enum(["html", "pdf"]),
  markdown: z.string().max(2 * 1024 * 1024),
  pseudo: z.string().max(64).optional(),
});

export interface RenderJobView {
  id: string;
  document_id: string;
  format: "html" | "pdf";
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  source_hash: Buffer;
  result_path: string | null;
  error: string | null;
  timings_ms: { pandoc?: number; latex?: number; total?: number } | null;
  page_count: number | null;
}

/** Statut au format `RenderStatus` (openapi). `resultUrl` nullptr tant que non terminé. */
export function renderStatusJson(job: RenderJobView, resultUrlBase: string) {
  return {
    jobId: job.id,
    status: job.status,
    resultUrl: job.status === "done" && job.result_path ? `${resultUrlBase}/${job.id}/result` : null,
    error: job.error,
    timingsMs: job.timings_ms ?? null,
    pageCount: job.page_count,
  };
}

export async function renderRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { pool } = deps;

  /* --------------------------------------------------- lancer un rendu */
  app.post("/api/documents/:id/render", async (request, reply) => {
    const user = await requireUser(deps, request);
    // Propriétaire OU membre du projet (tout rôle — comme un invité en
    // lecture, décision D17/D26).
    await requireDocumentAccess(deps, user.userId, routeParams<{ id: string }>(request).id);
    const body = parse(RenderBody, request.body ?? {});
    const result = await enqueueRender(deps, {
      documentId: routeParams<{ id: string }>(request).id,
      format: body.format,
      markdown: body.markdown,
      requestedBy: { kind: "user", id: user.userId },
    });
    return reply.status(202).send({
      jobId: result.jobId,
      status: result.status,
      reused: result.reused,
    });
  });

  /* ----------------------------------------------------- statut d'un job */
  app.get("/api/documents/:id/renders/:jobId", async (request) => {
    const user = await requireUser(deps, request);
    await requireDocumentAccess(deps, user.userId, routeParams<{ id: string }>(request).id, { notFoundIfForeign: true });
    const job = await findRenderJobById(pool, routeParams<{ jobId: string }>(request).jobId);
    // Job inconnu ou rattaché à un autre document → 404 (pas de fuite).
    if (!job || job.document_id !== routeParams<{ id: string }>(request).id) throw notFound("Tâche introuvable");
    return renderStatusJson(job, `/api/documents/${routeParams<{ id: string }>(request).id}/renders`);
  });

  /* ------------------------------------------ résultat (route auxiliaire) */
  app.get("/api/documents/:id/renders/:jobId/result", async (request, reply) => {
    const user = await requireUser(deps, request);
    await requireDocumentAccess(deps, user.userId, routeParams<{ id: string }>(request).id, { notFoundIfForeign: true });
    const job = await findRenderJobById(pool, routeParams<{ jobId: string }>(request).jobId);
    if (!job || job.document_id !== routeParams<{ id: string }>(request).id) {
      throw notFound("Résultat introuvable");
    }
    if (job.status === "queued" || job.status === "running") {
      throw conflict("Rendu pas encore terminé — réessayer");
    }
    if (job.status !== "done") throw notFound("Résultat introuvable");
    const file = await readResultFile(deps.config.RESULTS_DIR, job.result_path);
    if (!file) throw notFound("Résultat introuvable");
    return reply
      .header("Content-Type", file.contentType)
      .header("Content-Length", file.body.byteLength)
      .header("Cache-Control", "private, no-store")
      .send(file.body);
  });
}