/**
 * routes/auth.ts — /api/auth/* (openapi : register, login, logout, me).
 *
 * D24 : l'inscription peut être désactivée par l'administrateur (table
 * `settings`) ; le PREMIER compte créé (instance vide — assistant /launchpad)
 * est l'administrateur. D25 : les comptes SSO n'ont pas de mot de passe local.
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import {
  authenticateFromCookie,
  clearSessionCookie,
  createSessionForUser,
  destroySession,
  setSessionCookie,
} from "../auth/sessions.js";
import { countUsers, createUser, findUserByEmail } from "../db/queries/users.js";
import { isRegistrationEnabled } from "../db/queries/settings.js";
import { conflict, forbidden, unauthorized } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { sanitizePseudo } from "../lib/sanitize.js";

const RegisterBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(10).max(128),
  pseudo: z.string().min(1).max(64),
});

const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function userJson(u: { id: string; email: string; pseudo: string; is_admin: boolean; created_at: Date }) {
  return {
    id: u.id,
    email: u.email,
    pseudo: u.pseudo,
    isAdmin: u.is_admin,
    createdAt: u.created_at.toISOString(),
  };
}

export async function authRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool } = deps;

  app.post("/api/auth/register", async (request, reply) => {
    const body = parse(RegisterBody, request.body);
    const pseudo = sanitizePseudo(body.pseudo);
    if (!pseudo) throw unauthorized("Pseudo invalide");

    // Instance vide → l'inscription est toujours ouverte (assistant
    // /launchpad) et le compte créé est L'administrateur (D24). Sinon :
    // l'administrateur peut avoir désactivé l'inscription.
    const existingCount = await countUsers(pool);
    const isFirstUser = existingCount === 0;
    if (!isFirstUser && !(await isRegistrationEnabled(pool))) {
      throw forbidden("Inscriptions désactivées");
    }

    const existing = await findUserByEmail(pool, body.email);
    if (existing) throw conflict("Email déjà utilisé");

    let user;
    try {
      user = await createUser(pool, {
        email: body.email,
        passwordHash: await hashPassword(body.password, config),
        pseudo,
        isAdmin: isFirstUser,
      });
    } catch (error) {
      // Course : l'index unique sur lower(email) tranche.
      if ((error as { code?: string }).code === "23505") throw conflict("Email déjà utilisé");
      throw error;
    }

    const token = await createSessionForUser(pool, config, user.id, request);
    setSessionCookie(reply, config, token);
    return reply.status(201).send(userJson(user));
  });

  app.post("/api/auth/login", async (request, reply) => {
    const body = parse(LoginBody, request.body);
    const user = await findUserByEmail(pool, body.email);
    if (!user) throw unauthorized("Identifiants invalides");
    // Compte SSO sans mot de passe local (D25) : verify("") échoue → 401.
    const ok = await verifyPassword(user.password_hash ?? "", body.password);
    if (!ok) throw unauthorized("Identifiants invalides");

    const token = await createSessionForUser(pool, config, user.id, request);
    setSessionCookie(reply, config, token);
    return userJson(user);
  });

  app.post("/api/auth/logout", async (_request, reply) => {
    await destroySession(pool, _request);
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.get("/api/auth/me", async (request) => {
    const session = await authenticateFromCookie(pool, config, request);
    if (!session) throw unauthorized();
    request.user = session;
    const user = await findUserByEmail(pool, session.email);
    if (!user) throw unauthorized();
    return userJson(user);
  });
}