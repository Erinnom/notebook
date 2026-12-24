/**
 * routes/documents.ts — /api/documents* (openapi : list, create, get, patch,
 * delete, export.pdf).
 */

import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import * as Y from "yjs";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireDocumentAccess, requireUser, requireProjectRole, routeParams } from "../lib/guard.js";
import { conflict, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import {
  countActiveDocuments,
  createDocument,
  decodeCursor,
  getDocument,
  listDocuments,
  softDeleteDocument,
  updateDocumentFields,
} from "../db/queries/documents.js";
import { ensureDefaultProject } from "../db/queries/projects.js";
import { findActivePdf, findLatestDonePdf } from "../db/queries/renderJobs.js";
import { enqueueRender } from "../render/queue.js";
import { readResultFile } from "../render/results.js";

/** Clé du Y.Text partagé — convention FRONT (web/src/collab/ydoc.ts),
 *  à figer en Phase 3 (voir REPORT-phase2.md). */
export const YTEXT_KEY = "default";

const MAX_DOCUMENTS_PER_USER = 500;
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;

/** Création : titre/markdown optionnels ; projet attribué OBLIGATOIREMENT
 *  (explicite via `projectId`, sinon le projet par défaut de l'utilisateur —
 *  décision D16 ; créé à la demande s'il n'en a aucun). */
const CreateBody = z.object({
  title: z.string().min(1).max(200).optional(),
  markdown: z.string().max(MAX_MARKDOWN_BYTES).optional().default(""),
  projectId: z.string().uuid().optional(),
});

/** PATCH : renommage ET/OU déplacement vers un autre projet (au moins un champ). */
const PatchBody = z
  .object({
    title: z.string().min(1).max(200).optional(),
    projectId: z.string().uuid().optional(),
  })
  .refine((body) => body.title !== undefined || body.projectId !== undefined, {
    message: "Au moins un champ parmi title, projectId",
  });

const ListQuery = z.object({
  q: z.string().max(200).optional(),
  projectId: z.string().uuid().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

function documentJson(doc: {
  id: string;
  title: string;
  updated_at: Date;
  owner_id: string;
  project_id: string | null;
  latest_pdf_job_id: string | null;
  share_count?: number;
  /** Rôle effectif de l'appelant (getDocument avec userId — bug d'accès
   *  2026-12-24) ; null quand la requête interne n'a pas de session. */
  my_role?: string | null;
}) {
  return {
    id: doc.id,
    title: doc.title,
    updatedAt: doc.updated_at.toISOString(),
    ownerId: doc.owner_id,
    projectId: doc.project_id,
    myRole: doc.my_role ?? null,
    latestPdfJobId: doc.latest_pdf_job_id,
    shareCount: doc.share_count ?? 0,
  };
}

/** Amorce un Y.Doc à partir du markdown fourni à la création. */
function seedYjsState(markdown: string): Buffer {
  const doc = new Y.Doc();
  doc.getText(YTEXT_KEY).insert(0, markdown);
  const state = Buffer.from(Y.encodeStateAsUpdateV2(doc));
  doc.destroy();
  return state;
}

export async function documentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { pool } = deps;

  /* ------------------------------------------------------------ list */
  app.get("/api/documents", { preHandler: requireUserGuard(deps) }, async (request) => {
    const user = request.user!;
    const query = parse(ListQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const { items, nextCursor } = await listDocuments(pool, user.userId, {
      q: query.q,
      projectId: query.projectId,
      cursor,
      limit: query.limit,
    });
    return {
      items: items.map((i) => ({
        id: i.id,
        title: i.title,
        updatedAt: i.updated_at.toISOString(),
        ownerPseudo: i.owner_pseudo,
      })),
      nextCursor,
    };
  });

  /* --------------------------------------------------------- create */
  app.post("/api/documents", { preHandler: requireUserGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const body = parse(CreateBody, request.body ?? {});

    const count = await countActiveDocuments(pool, user.userId);
    if (count >= MAX_DOCUMENTS_PER_USER) {
      throw conflict(`Limite de ${MAX_DOCUMENTS_PER_USER} documents atteinte`);
    }

    // Projet obligatoire (D16) : explicite — propriétaire OU membre avec un
    // rôle ≥ write (D26) — ou le projet par défaut de l'utilisateur (créé à
    // la demande s'il n'en a aucun).
    let projectId: string;
    if (body.projectId) {
      await requireProjectRole(deps, user.userId, body.projectId, "write");
      projectId = body.projectId;
    } else {
      projectId = (await ensureDefaultProject(pool, user.userId)).id;
    }

    const title = body.title ?? "Sans titre";
    const markdown = body.markdown ?? "";
    const yjsState = markdown.length > 0 ? seedYjsState(markdown) : null;
    const doc = await createDocument(pool, {
      ownerId: user.userId,
      title,
      projectId,
      yjsState,
      contentMd: markdown.length > 0 ? markdown : null,
    });
    return reply.status(201).send(documentJson(doc));
  });

  /* ------------------------------------------------------------ get */
  app.get("/api/documents/:id", { preHandler: requireUserGuard(deps) }, async (request) => {
    const user = request.user!;
    const doc = await requireDocumentAccess(deps, user.userId, routeParams<{ id: string }>(request).id, {
      notFoundIfForeign: true,
    });
    return documentJson(doc);
  });

  /* ---------------------------------------------------------- patch */
  // Renommage ET/OU déplacement (D26) : propriétaire ou membre ≥ write.
  app.patch("/api/documents/:id", { preHandler: requireUserGuard(deps) }, async (request) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireDocumentAccess(deps, user.userId, id, { minRole: "write" });
    const body = parse(PatchBody, request.body ?? {});
    if (body.projectId) {
      await requireProjectRole(deps, user.userId, body.projectId, "write");
    }
    const doc = await updateDocumentFields(pool, id, {
      title: body.title,
      projectId: body.projectId,
    });
    if (!doc) throw notFound("Document introuvable");
    // Relecture AVEC le rôle effectif de l'appelant (`myRole`) : la réponse du
    // PATCH alimente l'état du front (renommage depuis l'arborescence) — sans
    // elle, `myRole: null` ferait basculer l'éditeur en lecture seule.
    const fresh = await getDocument(pool, id, user.userId);
    return documentJson(fresh ?? doc);
  });

  /* --------------------------------------------------------- delete */
  app.delete("/api/documents/:id", { preHandler: requireUserGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireDocumentAccess(deps, user.userId, id, { minRole: "write" });
    await softDeleteDocument(pool, id);
    return reply.status(204).send();
  });

  /* ----------------------------------------------------- export.pdf */
  app.get("/api/documents/:id/export.pdf", { preHandler: requireUserGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const doc = await requireDocumentAccess(deps, user.userId, routeParams<{ id: string }>(request).id, {
      notFoundIfForeign: true,
    });

    // 1. Dernier PDF terminé → on sert le fichier.
    const done = await findLatestDonePdf(pool, doc.id);
    if (done?.result_path) {
      const file = await readResultFile(deps.config.RESULTS_DIR, done.result_path);
      if (file) {
        return reply
          .header("Content-Type", file.contentType)
          .header("Content-Length", file.body.byteLength)
          .header("Cache-Control", "private, no-store")
          .send(file.body);
      }
    }

    // 2. Compilation en cours → 409 (réessayer).
    const active = await findActivePdf(pool, doc.id);
    if (active) {
      throw conflict("Compilation déjà en cours — réessayer");
    }

    // 3. Jamais compilé (ou échecs) → on lance la compilation, 409.
    await enqueueRender(deps, {
      documentId: doc.id,
      format: "pdf",
      markdown: doc.content_md ?? "",
      requestedBy: { kind: "user", id: user.userId },
    });
    throw conflict("Compilation lancée — réessayer");
  });
}

/** Garde « session requise » réutilisable (401 sinon). */
function requireUserGuard(deps: AppDeps) {
  return async (request: import("fastify").FastifyRequest): Promise<void> => {
    await requireUser(deps, request);
  };
}