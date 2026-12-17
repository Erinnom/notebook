/**
 * guard.ts — gardes d'authentification/réutilisation pour les routes.
 */

import type { FastifyRequest } from "fastify";
import type { AppDeps } from "../deps.js";
import { authenticateFromCookie, type SessionContext } from "../auth/sessions.js";
import { forbidden, notFound, unauthorized } from "./errors.js";
import type { DocumentRow } from "../db/queries/documents.js";
import { getDocument } from "../db/queries/documents.js";
import type { ProjectRow } from "../db/queries/projects.js";
import { getProject } from "../db/queries/projects.js";

/**
 * Params de route typés : l'inférence générique de Fastify ne traverse pas
 * les modules de routes (app reçu en paramètre) — on cast explicitement.
 */
export function routeParams<T extends Record<string, string>>(request: { params: unknown }): T {
  return request.params as T;
}

/** Exige une session valide ; 401 sinon. Attache `request.user`. */
export async function requireUser(deps: AppDeps, request: FastifyRequest): Promise<SessionContext> {
  const session = await authenticateFromCookie(deps.pool, deps.config, request);
  if (!session) throw unauthorized();
  request.user = session;
  return session;
}

export function sessionPreHandler(deps: AppDeps) {
  return async (request: FastifyRequest): Promise<void> => {
    await requireUser(deps, request);
  };
}

/**
 * Document accessible à l'utilisateur :
 * - `notFoundIfForeign = true` → 404 si non-propriétaire (GET, openapi) ;
 * - sinon 403 (PATCH/DELETE/partages, openapi).
 */
export async function requireDocument(
  deps: AppDeps,
  userId: string,
  documentId: string,
  opts: { notFoundIfForeign?: boolean } = {},
): Promise<DocumentRow & { share_count: number }> {
  const doc = await getDocument(deps.pool, documentId);
  if (!doc) throw notFound("Document introuvable");
  if (doc.owner_id !== userId) {
    if (opts.notFoundIfForeign) throw notFound("Document introuvable");
    throw forbidden();
  }
  return doc;
}

/**
 * Projet possédé par l'utilisateur (routes partages — décision D17) :
 * 404 si absent OU d'autrui (confidentialité D16 : un projet d'autrui est
 * indistinguable d'un inexistant).
 */
export async function requireProject(
  deps: AppDeps,
  userId: string,
  projectId: string,
): Promise<ProjectRow> {
  const project = await getProject(deps.pool, projectId);
  if (!project || project.owner_id !== userId) throw notFound("Projet introuvable");
  return project;
}