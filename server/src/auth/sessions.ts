/**
 * sessions.ts — sessions opaques hachées (D4).
 *
 * Jeton cookie 256 bits (base64url, 43 car.) ; en base SHA-256 du jeton.
 * Cookie `nb_session` : HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age=TTL.
 */

import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.js";
import type { Pool } from "pg";
import { sessionToken as newToken, tokenHash } from "../lib/ids.js";
import {
  createSession,
  deleteSessionByHash,
  findActiveSession,
  touchSession,
  type AuthenticatedSession,
} from "../db/queries/sessions.js";

export const SESSION_COOKIE = "nb_session";

export interface SessionContext {
  sessionId: string;
  userId: string;
  email: string;
  pseudo: string;
  isAdmin: boolean;
  expiresAt: Date;
}

export function sessionCookieOptions(config: Config) {
  return {
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "lax" as const,
    maxAge: config.SESSION_TTL_SEC,
  };
}

/** Crée une session ; retourne le jeton en clair (à poser dans le cookie). */
export async function createSessionForUser(
  pool: Pool,
  config: Config,
  userId: string,
  request: FastifyRequest,
): Promise<string> {
  const token = newToken();
  await createSession(pool, {
    userId,
    tokenHash: tokenHash(token),
    ttlSec: config.SESSION_TTL_SEC,
    ip: request.ip,
    userAgent: request.headers["user-agent"] ?? null,
  });
  return token;
}

/**
 * Authentifie une requête depuis le cookie. Rafraîchit l'expiration de façon
 * glissante (au plus 1×/heure par session). Null si absente/invalide/expirée.
 */
export async function authenticateFromCookie(
  pool: Pool,
  config: Config,
  request: FastifyRequest,
): Promise<SessionContext | null> {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return null;
  return authenticateFromToken(pool, config, token);
}

export async function authenticateFromToken(
  pool: Pool,
  config: Config,
  token: string,
): Promise<SessionContext | null> {
  const session = await findActiveSession(pool, tokenHash(token));
  if (!session) return null;
  await touchSession(pool, session.id, config.SESSION_TTL_SEC);
  return {
    sessionId: session.id,
    userId: session.user_id,
    email: session.email,
    pseudo: session.pseudo,
    isAdmin: session.is_admin,
    expiresAt: session.expires_at,
  };
}

export async function destroySession(pool: Pool, request: FastifyRequest): Promise<void> {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return;
  await deleteSessionByHash(pool, tokenHash(token));
}

export function setSessionCookie(reply: FastifyReply, config: Config, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions(config));
}

export function clearSessionCookie(reply: FastifyReply, config: Config): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, secure: true, sameSite: "lax" });
  void config;
}

export type { AuthenticatedSession };