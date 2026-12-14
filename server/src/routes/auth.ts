/**
 * routes/auth.ts — /api/auth/* (openapi : register, login, logout, me).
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
import { createUser, findUserByEmail } from "../db/queries/users.js";
import { conflict, unauthorized } from "../lib/errors.js";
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

function userJson(u: { id: string; email: string; pseudo: string; created_at: Date }) {
  return { id: u.id, email: u.email, pseudo: u.pseudo, createdAt: u.created_at.toISOString() };
}

export async function authRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool } = deps;

  app.post("/api/auth/register", async (request, reply) => {
    const body = parse(RegisterBody, request.body);
    const pseudo = sanitizePseudo(body.pseudo);
    if (!pseudo) throw unauthorized("Pseudo invalide");

    const existing = await findUserByEmail(pool, body.email);
    if (existing) throw conflict("Email déjà utilisé");

    let user;
    try {
      user = await createUser(pool, {
        email: body.email,
        passwordHash: await hashPassword(body.password, config),
        pseudo,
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
    const ok = await verifyPassword(user.password_hash, body.password);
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