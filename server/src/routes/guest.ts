/**
 * routes/guest.ts — accès invité par jeton de partage (openapi :
 * resolveShare, guestRender, guestRenderStatus) + route auxiliaire
 * `…/result`. Le jeton dans le chemin est la preuve : aucune cookie,
 * aucun CSRF (openapi description).
 *
 * Décision D17 : le partage porte sur le PROJET — la résolution renvoie le
 * projet et TOUS ses documents ; le rendu invité vise le document choisi
 * (`documentId` du corps, sinon le plus récemment modifié) tant qu'il
 * appartient au projet.
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { conflict, forbidden, gone, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { tokenHash } from "../lib/ids.js";
import {
  findShareByTokenHash,
  touchShareLastUsed,
  type ShareWithContext,
} from "../db/queries/shares.js";
import { getDocument, listProjectDocuments } from "../db/queries/documents.js";
import { findRenderJobForProject } from "../db/queries/renderJobs.js";
import { enqueueRender } from "../render/queue.js";
import { readResultFile } from "../render/results.js";
import { renderStatusJson, type RenderJobView } from "./render.js";
import { SpellcheckBody } from "./spellcheck.js";
import { checkSpell } from "../lib/spellcheck.js";

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const RenderBody = z.object({
  format: z.enum(["html", "pdf"]),
  markdown: z.string().max(2 * 1024 * 1024),
  pseudo: z.string().max(64).optional(),
  /** Document visé par le rendu (invité) — doit appartenir au projet partagé ;
   *  absent → le document le plus récemment modifié du projet. */
  documentId: z.string().uuid().optional(),
});

/**
 * Résout un jeton de partage : null si inconnu (format inclus),
 * 410 si révoqué/expiré/projet vidé. `last_used_at` au plus 1×/min.
 */
async function resolveGuestShare(
  deps: AppDeps,
  token: string,
): Promise<ShareWithContext & { documents: Array<{ id: string; title: string; updated_at: Date }> }> {
  const { pool } = deps;
  if (!SHARE_TOKEN_RE.test(token)) throw notFound("Lien de partage introuvable");
  const share = await findShareByTokenHash(pool, tokenHash(token));
  if (!share) throw notFound("Lien de partage introuvable");
  if (share.revoked_at !== null) throw gone("Lien révoqué");
  if (share.expires_at !== null && share.expires_at.getTime() <= Date.now()) {
    throw gone("Lien expiré");
  }
  const documents = await listProjectDocuments(pool, share.project_id);
  if (documents.length === 0) throw gone("Projet sans document");
  await touchShareLastUsed(pool, share.id);
  return { ...share, documents };
}

export async function guestRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { pool } = deps;

  /* ------------------------------------------------- résoudre un lien */
  app.get("/api/s/:token", async (request) => {
    const token = (request.params as { token: string }).token;
    const share = await resolveGuestShare(deps, token);
    return {
      projectId: share.project_id,
      projectName: share.project_name,
      role: share.role,
      expiresAt: share.expires_at ? share.expires_at.toISOString() : null,
      documents: share.documents.map((document) => ({
        id: document.id,
        title: document.title,
        updatedAt: document.updated_at.toISOString(),
      })),
    };
  });

  /* ------------------------------------------------ rendu invité (202) */
  app.post("/api/s/:token/render", async (request, reply) => {
    const token = (request.params as { token: string }).token;
    const share = await resolveGuestShare(deps, token);
    const body = parse(RenderBody, request.body ?? {});

    // Document visé : explicite (doit appartenir au projet) ou le plus
    // récemment modifié (resolveGuestShare garantit qu'il en existe un).
    let documentId: string;
    if (body.documentId) {
      const doc = await getDocument(pool, body.documentId);
      if (!doc) throw notFound("Document introuvable");
      if (doc.project_id !== share.project_id) throw forbidden("Document hors du projet partagé");
      documentId = doc.id;
    } else {
      documentId = share.documents[0]!.id;
    }

    const result = await enqueueRender(deps, {
      documentId,
      format: body.format,
      markdown: body.markdown,
      requestedBy: { kind: "guest", shareId: share.id },
    });
    return reply.status(202).send({
      jobId: result.jobId,
      status: result.status,
      reused: result.reused,
    });
  });

  /* --------------------------------------------- statut rendu invité */
  app.get("/api/s/:token/renders/:jobId", async (request) => {
    const token = (request.params as { token: string }).token;
    const share = await resolveGuestShare(deps, token);
    const job = await findRenderJobForProject(
      pool,
      (request.params as { jobId: string }).jobId,
      share.project_id,
    );
    if (!job) throw notFound("Tâche introuvable");
    return renderStatusJson(job as RenderJobView, `/api/s/${token}/renders`);
  });

  /* ------------------------- résultat (route auxiliaire, invité) */
  app.get("/api/s/:token/renders/:jobId/result", async (request, reply) => {
    const params = request.params as { token: string; jobId: string };
    const share = await resolveGuestShare(deps, params.token);
    const job = await findRenderJobForProject(pool, params.jobId, share.project_id);
    if (!job) throw notFound("Résultat introuvable");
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

  /* ------------------------------------- orthographe invité (D19) */
  // Même proxy que /api/spellcheck ; le jeton de partage est la preuve
  // (aucun cookie ni CSRF — hook onRequest déjà exempt /api/s/*).
  app.post("/api/s/:token/spellcheck", async (request) => {
    const token = (request.params as { token: string }).token;
    await resolveGuestShare(deps, token);
    const body = parse(SpellcheckBody, request.body ?? {});
    return checkSpell(deps.config, body.text, body.language ?? "fr");
  });
}