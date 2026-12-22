/**
 * routes/projects.ts — /api/projects* (openapi : listProjects, createProject,
 * renameProject, deleteProject — décision D16 ; partage entre utilisateurs
 * inscrits — décision D26).
 *
 * Un projet possède ses documents ; sa suppression les supprime EN CASCade
 * (documents y compris corbeille, assets, jobs de rendu, partages du projet —
 * décision utilisateur 2026-12-18 ; voir queries/projects.deleteProject). La
 * route purge ensuite les dossiers d'images UPLOADS_DIR/<document> des
 * documents supprimés.
 *
 * Confidentialité : un projet sans accès est INDISTINGUABLE d'un projet
 * inexistant (404 partout — aucune énumération possible).
 *
 * D26 — membres : un projet d'un utilisateur peut être partagé à d'autres
 * comptes inscrits (rôles read/write/manage ; le propriétaire est un rôle
 * implicite au-dessus). GET /api/projects/shared liste les projets reçus
 * (« Partagés avec moi ») ; DELETE …/members/me permet de quitter un projet ;
 * POST …/transfer cède la propriété (l'ancien propriétaire devient membre
 * « manage »).
 */

import { rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import {
  requireProjectAccess,
  requireProjectRole,
  requireUser,
  routeParams,
} from "../lib/guard.js";
import { conflict, forbidden, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  renameProject,
} from "../db/queries/projects.js";
import {
  addMember,
  listMembers,
  listSharedProjects,
  removeMember,
  transferProject,
  updateMemberRole,
  type MemberRole,
} from "../db/queries/members.js";
import { findUserByEmail } from "../db/queries/users.js";

/** Nom de projet : 1 à 80 caractères (aligné sur la contrainte SQL). */
const NameBody = z.object({
  name: z.string().trim().min(1).max(80),
});

const MemberBody = z.object({
  email: z.string().email().max(254),
  role: z.enum(["read", "write", "manage"]),
});

const MemberRoleBody = z.object({
  role: z.enum(["read", "write", "manage"]),
});

const TransferBody = z.object({
  userId: z.string().uuid(),
});

function projectJson(project: { id: string; name: string; created_at: Date; updated_at: Date }) {
  return {
    id: project.id,
    name: project.name,
    createdAt: project.created_at.toISOString(),
    updatedAt: project.updated_at.toISOString(),
  };
}

function memberJson(member: { user_id: string; email: string; pseudo: string; role: MemberRole; created_at: Date }) {
  return {
    userId: member.user_id,
    email: member.email,
    pseudo: member.pseudo,
    role: member.role,
    createdAt: member.created_at.toISOString(),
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

  /* ------------------------------------------ partagés avec moi (D26) */
  // ATTENTION : déclarée AVANT /api/projects/:id (le segment « shared »
  // sinon avalé par le paramètre).
  app.get("/api/projects/shared", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    const projects = await listSharedProjects(pool, user.userId);
    return {
      items: projects.map((project) => ({
        id: project.id,
        name: project.name,
        ownerPseudo: project.owner_pseudo,
        role: project.role,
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

  /* ----------------------------------------------------------- get */
  // Détail d'un projet ACCESSIBLE (propriétaire ou membre — D26) :sert aux
  // pages de gestion côté client sans énumération. 404 sans accès.
  app.get("/api/projects/:id", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    const project = await requireProjectAccess(deps, user.userId, id);
    return {
      ...projectJson(project),
      ownerPseudo: await ownerPseudo(pool, project.owner_id),
      myRole: project.owner_id === user.userId ? "owner" : await memberRoleOf(pool, user.userId, id),
    };
  });

  /* ---------------------------------------------------------- patch */
  // Renommage : propriétaire OU membre « manage » (D26).
  app.patch("/api/projects/:id", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireProjectRole(deps, user.userId, id, "manage");
    const body = parse(NameBody, request.body ?? {});
    const project = await renameProject(pool, id, body.name);
    if (!project) throw notFound("Projet introuvable");
    return projectJson(project);
  });

  /* --------------------------------------------------------- delete */
  // Suppression : PROPRIÉTAIRE uniquement (les membres gèrent, ils ne
  // détruisent pas — D26). Un membre qui tente la suppression : 403 (il a
  // accès au projet, son rôle manque).
  app.delete("/api/projects/:id", { preHandler: sessionGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireProjectRole(deps, user.userId, id, "manage");
    const project = await getProject(pool, id);
    if (!project) throw notFound("Projet introuvable");
    if (project.owner_id !== user.userId) throw forbidden("Seul le propriétaire peut supprimer le projet");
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

  /* ------------------------------------------------- membres (D26) */
  app.get("/api/projects/:id/members", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireProjectRole(deps, user.userId, id, "manage");
    const members = await listMembers(pool, id);
    return members.map(memberJson);
  });

  app.post("/api/projects/:id/members", { preHandler: sessionGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireProjectRole(deps, user.userId, id, "manage");
    const body = parse(MemberBody, request.body ?? {});

    const project = await getProject(pool, id);
    if (!project) throw notFound("Projet introuvable");
    const target = await findUserByEmail(pool, body.email);
    if (!target) throw notFound("Utilisateur introuvable");
    if (target.id === project.owner_id) throw conflict("L'utilisateur est déjà propriétaire du projet");

    try {
      const member = await addMember(pool, { projectId: id, userId: target.id, role: body.role });
      return reply.status(201).send(memberJson(member));
    } catch (error) {
      // Course : la PRIMARY KEY (project, user) tranche le doublon.
      if ((error as { code?: string }).code === "23505") {
        throw conflict("L'utilisateur est déjà membre du projet");
      }
      throw error;
    }
  });

  app.patch(
    "/api/projects/:id/members/:userId",
    { preHandler: sessionGuard(deps) },
    async (request) => {
      const user = request.user!;
      const { id, userId } = routeParams<{ id: string; userId: string }>(request);
      await requireProjectRole(deps, user.userId, id, "manage");
      const body = parse(MemberRoleBody, request.body ?? {});
      const updated = await updateMemberRole(pool, id, userId, body.role);
      if (!updated) throw notFound("Membre introuvable");
      const members = await listMembers(pool, id);
      const member = members.find((m) => m.user_id === userId);
      if (!member) throw notFound("Membre introuvable");
      return memberJson(member);
    },
  );

  app.delete(
    "/api/projects/:id/members/:userId",
    { preHandler: sessionGuard(deps) },
    async (request, reply) => {
      const user = request.user!;
      const { id, userId } = routeParams<{ id: string; userId: string }>(request);
      await requireProjectRole(deps, user.userId, id, "manage");
      const removed = await removeMember(pool, id, userId);
      if (!removed) throw notFound("Membre introuvable");
      return reply.status(204).send();
    },
  );

  /* --------------------------------------------- quitter (D26) */
  // Un membre quitte le projet ; le propriétaire, lui, cède (transfer) ou
  // supprime le projet. (find-my-way : le segment statique « me » l'emporte
  // sur le paramètre « :userId », quel que soit l'ordre de déclaration.)
  app.delete("/api/projects/:id/members/me", { preHandler: sessionGuard(deps) }, async (request, reply) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    const project = await getProject(pool, id);
    if (!project) throw notFound("Projet introuvable");
    if (project.owner_id === user.userId) {
      throw conflict("Le propriétaire ne quitte pas son projet — cédez-le (transfert) ou supprimez-le");
    }
    const removed = await removeMember(pool, id, user.userId);
    if (!removed) throw notFound("Vous n'êtes pas membre de ce projet");
    return reply.status(204).send();
  });

  /* --------------------------------------------- transfert (D26) */
  // Cession de propriété à un membre : le cédant devient membre « manage ».
  app.post("/api/projects/:id/transfer", { preHandler: sessionGuard(deps) }, async (request) => {
    const user = request.user!;
    const id = routeParams<{ id: string }>(request).id;
    await requireProjectRole(deps, user.userId, id, "manage");
    const project = await getProject(pool, id);
    if (!project) throw notFound("Projet introuvable");
    if (project.owner_id !== user.userId) {
      throw forbidden("Seul le propriétaire peut céder le projet");
    }
    const body = parse(TransferBody, request.body ?? {});
    if (body.userId === user.userId) throw conflict("Déjà propriétaire du projet");
    const transferred = await transferProject(pool, id, user.userId, body.userId);
    if (!transferred) throw notFound("Membre introuvable");
    return { id, ownerId: body.userId };
  });
}

/** Pseudo du propriétaire (détail projet). */
async function ownerPseudo(pool: AppDeps["pool"], ownerId: string): Promise<string> {
  const { rows } = await pool.query<{ pseudo: string }>(
    "SELECT pseudo FROM users WHERE id = $1",
    [ownerId],
  );
  return rows[0]?.pseudo ?? "";
}

/** Rôle d'adhésion (détail projet — le propriétaire est traité par l'appelant). */
async function memberRoleOf(pool: AppDeps["pool"], userId: string, projectId: string): Promise<MemberRole> {
  const { rows } = await pool.query<{ role: MemberRole }>(
    "SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2",
    [projectId, userId],
  );
  return rows[0]?.role ?? "read";
}

/** Garde « session requise » réutilisable (401 sinon). */
function sessionGuard(deps: AppDeps) {
  return async (request: import("fastify").FastifyRequest): Promise<void> => {
    await requireUser(deps, request);
  };
}