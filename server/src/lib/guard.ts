/**
 * guard.ts — gardes d'authentification/réutilisation pour les routes.
 *
 * D26 : les droits sur un projet suivent la hiérarchie
 * owner > manage > write > read — le propriétaire est implicite
 * (projects.owner_id), les membres sont additifs (project_members). Un projet
 * sans accès est INDISTINGUABLE d'un projet inexistant (404 — confidentialité
 * D16) ; un accès existant mais de rôle insuffisant est un 403.
 */

import type { FastifyRequest } from "fastify";
import type { AppDeps } from "../deps.js";
import { authenticateFromCookie, type SessionContext } from "../auth/sessions.js";
import { forbidden, notFound, unauthorized } from "./errors.js";
import type { DocumentRow } from "../db/queries/documents.js";
import { getDocument } from "../db/queries/documents.js";
import type { ProjectRow } from "../db/queries/projects.js";
import { getProject } from "../db/queries/projects.js";
import type { MemberRole, ProjectRole } from "../db/queries/members.js";
import { resolveProjectRole } from "../db/queries/members.js";

/** Classement des rôles (plus haut = plus de droits). */
const ROLE_RANK: Record<ProjectRole, number> = { owner: 3, manage: 2, write: 1, read: 0 };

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

/** Exige un administrateur (D24) ; 403 sinon. La session doit être préalable. */
export function requireAdminGuard(deps: AppDeps) {
  return async (request: FastifyRequest): Promise<void> => {
    const session = await requireUser(deps, request);
    if (!session.isAdmin) throw forbidden("Réservé à l'administrateur");
  };
}

/**
 * Document accessible à l'utilisateur :
 * - `notFoundIfForeign = true` → 404 si ni possédé ni accessible (GET, openapi) ;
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
 * Accès DOCUMENT par adhésion au projet (D26) : propriétaire (accès total) ou
 * membre du projet avec un rôle ≥ `minRole` (hiérarchie D26). Sans accès :
 * 404 si `notFoundIfForeign`, sinon 403. Rôle insuffisant : 403.
 */
export async function requireDocumentAccess(
  deps: AppDeps,
  userId: string,
  documentId: string,
  opts: { minRole?: MemberRole; notFoundIfForeign?: boolean } = {},
): Promise<DocumentRow & { share_count: number }> {
  // `userId` fournit le rôle EFFECTIF (`my_role`) sur la ligne retournée —
  // GET /api/documents/:id l'expose (`myRole`) pour que le front calcule le
  // vrai droit d'édition (bug d'accès 2026-12-24).
  const doc = await getDocument(deps.pool, documentId, userId);
  if (!doc) throw notFound("Document introuvable");
  if (doc.owner_id === userId) return doc;

  if (doc.project_id) {
    const role = await resolveProjectRole(deps.pool, userId, doc.project_id);
    if (role) {
      const min = opts.minRole ? ROLE_RANK[opts.minRole] : ROLE_RANK.read;
      if (ROLE_RANK[role] >= min) return doc;
      throw forbidden("Droits insuffisants sur le projet");
    }
  }
  if (opts.notFoundIfForeign) throw notFound("Document introuvable");
  throw forbidden();
}

/**
 * Projet accessible avec un rôle ≥ `minRole` (D26) :
 * 404 si le projet est absent OU inaccessible (confidentialité D16),
 * 403 si l'accès existe mais que le rôle manque.
 */
export async function requireProjectRole(
  deps: AppDeps,
  userId: string,
  projectId: string,
  minRole: MemberRole,
): Promise<ProjectRow> {
  const project = await getProject(deps.pool, projectId);
  if (!project) throw notFound("Projet introuvable");
  const role = await resolveProjectRole(deps.pool, userId, projectId);
  if (!role) throw notFound("Projet introuvable");
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) throw forbidden("Droits insuffisants sur le projet");
  return project;
}

/**
 * Projet accessible (tout rôle) — lecture seule (détail projet, D26).
 * 404 si absent ou sans accès.
 */
export async function requireProjectAccess(
  deps: AppDeps,
  userId: string,
  projectId: string,
): Promise<ProjectRow> {
  const project = await getProject(deps.pool, projectId);
  if (!project) throw notFound("Projet introuvable");
  const role = await resolveProjectRole(deps.pool, userId, projectId);
  if (!role) throw notFound("Projet introuvable");
  return project;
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