/**
 * routes/projects.ts — /api/projects* (openapi : listProjects, createProject,
 * renameProject, deleteProject — décision D16).
 *
 * Un projet possède ses documents ; sa suppression les supprime EN CASCade
 * (documents y compris corbeille, assets, jobs de rendu, partages du projet —
 * décision utilisateur 2026-12-18 ; voir queries/projects.deleteProject). La
 * route purge ensuite les dossiers d'images UPLOADS_DIR/<document> des
 * documents supprimés.
 *
 * Confidentialité : un projet d'autrui est INDISTINGUABLE d'un projet
 * inexistant (404 partout — aucune énumération possible).
 */

import { rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireUser, routeParams } from "../lib/guard.js";
import { notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  renameProject,
} from "../db/queries/projects.js";

/** Nom de projet : 1 à 80 caractères (aligné sur la contrainte SQL). */
const NameBody = z.object({
  name: z.string().trim().min(1).max(80),
});

function projectJson(project: { id: string; name: string; created_at: Date; updated_at: Date }) {
  return {
    id: project.id,
    name: project.name,
    createdAt: project.created_at.toISOString(),
    updatedAt: project.updated_at.toISOString(),
  };
}

export async function projectRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { pool } = deps;

  /* ------------------------------------------------------------ list */
  app.get("/api/projects", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    /* Compte neuf : liste VIDÉE au démarrage (exigence utilisateur
     * 2026-12-21) — aucun projet pré-créé ; le tableau de bord affiche
     * l'état vide conçu. « Mes documents » n'est créé à la demande
     * (ensureDefaultProject) que par la création d'un document sans
     * projectId (routes/documents). */
    const projects = await listProjects(pool, user.userId);
    return {
      items: projects.map((project) => ({
        id: project.id,
        name: project.name,
        documentCount: project.document_count,
        updatedAt: project.updated_at.toISOString(),
      })),
    };
  });

  /* --------------------------------------------------------- create */
  app.post("/api/projects", { preHandler: sessionGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const body = parse(NameBody, request.body ?? {});
    const project = await createProject(pool, { ownerId: user.userId, name: body.name });
    return reply.status(201).send(projectJson(project));
  });

  /* ---------------------------------------------------------- patch */
  app.patch("/api/projects/:id", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    const existing = await getProject(pool, id);
    if (!existing || existing.owner_id !== user.userId) throw notFound("Projet introuvable");
    const body = parse(NameBody, request.body ?? {});
    const project = await renameProject(pool, id, body.name);
    if (!project) throw notFound("Projet introuvable");
    return projectJson(project);
  });

  /* --------------------------------------------------------- delete */
  app.delete("/api/projects/:id", { preHandler: sessionGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    const existing = await getProject(pool, id);
    if (!existing || existing.owner_id !== user.userId) throw notFound("Projet introuvable");
    const { documentIds } = await deleteProject(pool, id);
    // Purge des dossiers d'images des documents supprimés (storage_path
    // déterministe par document : UPLOADS_DIR/<document_id>/…). Best effort
    // après COMMIT : en cas d'échec, fichiers orphelins mais suppression acquise.
    await Promise.allSettled(
      documentIds.map((docId) =>
        rm(path.join(deps.config.UPLOADS_DIR, docId), { recursive: true, force: true }),
      ),
    );
    return reply.status(204).send();
  });
}

/** Garde « session requise » réutilisable (401 sinon). */
function sessionGuard(deps: AppDeps) {
  return async (request: import("fastify").FastifyRequest): Promise<void> => {
    await requireUser(deps, request);
  };
}