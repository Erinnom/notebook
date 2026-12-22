/**
 * routes/admin.ts — /api/admin/* (décision D24).
 *
 * GET  /api/admin/status          → PUBLIC : état de l'instance (vide ?
 *                                   inscription ouverte ? SSO configuré ?) —
 *                                   consulté par /launchpad et par la page de
 *                                   connexion.
 * GET  /api/admin/users           → liste des comptes (admin).
 * POST /api/admin/users/{id}/password → (ré)initialise le mot de passe (admin).
 * DELETE /api/admin/users/{id}    → supprime le compte (admin) ; projets,
 *                                   documents, assets et adhésions suivent en
 *                                   cascade ; purge best-effort des dossiers
 *                                   d'images (motif suppression de projet).
 * PATCH /api/admin/settings       → bascule de l'inscription (admin).
 *
 * Le SSO OIDC se configure par VARIABLES D'ENVIRONNEMENT (décision utilisateur
 * 2026-12-22) : le panneau d'affiche seulement l'état (oidcEnabled).
 */

import { rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireAdminGuard, requireUser, routeParams } from "../lib/guard.js";
import { hashPassword } from "../auth/password.js";
import { conflict, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { countAdmins, countUsers, deleteUser, listUsers, setUserPasswordHash } from "../db/queries/users.js";
import { REGISTRATION_KEY, isRegistrationEnabled, setSetting } from "../db/queries/settings.js";
import { oidcEnabled } from "../config.js";

const PasswordBody = z.object({
  password: z.string().min(10).max(128),
});

const SettingsBody = z.object({
  registrationEnabled: z.boolean(),
});

export async function adminRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool } = deps;

  /* --------------------------------------------- état (PUBLIC) */
  app.get("/api/admin/status", async (request) => {
    const instanceEmpty = (await countUsers(pool)) === 0;
    const registrationEnabled = instanceEmpty ? true : await isRegistrationEnabled(pool);
    //isAdmin : renseigné si une session est présente (UI), null sinon.
    let isAdmin: boolean | null = null;
    const session = await requireUser(deps, request).catch(() => null);
    if (session) isAdmin = session.isAdmin;
    return { instanceEmpty, registrationEnabled, oidcEnabled: oidcEnabled(config), isAdmin };
  });

  /* ------------------------------------------------ utilisateurs */
  app.get("/api/admin/users", { preHandler: requireAdminGuard(deps) }, async () => {
    const users = await listUsers(pool);
    return users.map((user) => ({
      id: user.id,
      email: user.email,
      pseudo: user.pseudo,
      isAdmin: user.is_admin,
      createdAt: user.created_at.toISOString(),
    }));
  });

  app.post(
    "/api/admin/users/:id/password",
    { preHandler: requireAdminGuard(deps) },
    async (request, reply) => {
      const id = routeParams<{ id: string }>(request).id;
      const body = parse(PasswordBody, request.body ?? {});
      const updated = await setUserPasswordHash(
        pool,
        id,
        await hashPassword(body.password, config),
      );
      if (!updated) throw notFound("Utilisateur introuvable");
      return reply.status(204).send();
    },
  );

  app.delete(
    "/api/admin/users/:id",
    { preHandler: requireAdminGuard(deps) },
    async (request, reply) => {
      const session = await requireUser(deps, request);
      const id = routeParams<{ id: string }>(request).id;
      if (id === session.userId) throw conflict("Impossible de se supprimer son propre compte");
      // Dernier admin : la suppression laisserait l'instance sans admin.
      const target = await listUsers(pool);
      const targetUser = target.find((user) => user.id === id);
      if (!targetUser) throw notFound("Utilisateur introuvable");
      if (targetUser.is_admin && (await countAdmins(pool)) <= 1) {
        throw conflict("Dernier administrateur — il ne peut pas être supprimé");
      }

      const removed = await deleteUser(pool, id);
      if (!removed) throw notFound("Utilisateur introuvable");
      // Purge best-effort des dossiers d'images des documents supprimés
      // (même motif que la suppression de projet — routes/projects.ts).
      await Promise.allSettled(
        removed.documentIds.map((docId) =>
          rm(path.join(config.UPLOADS_DIR, docId), { recursive: true, force: true }),
        ),
      );
      return reply.status(204).send();
    },
  );

  /* ---------------------------------------------------- réglages */
  app.patch("/api/admin/settings", { preHandler: requireAdminGuard(deps) }, async (request) => {
    const body = parse(SettingsBody, request.body ?? {});
    await setSetting(pool, REGISTRATION_KEY, body.registrationEnabled ? "true" : "false");
    return { registrationEnabled: body.registrationEnabled };
  });
}