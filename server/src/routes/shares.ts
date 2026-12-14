/**
 * routes/shares.ts — /api/documents/{id}/shares (openapi : listShares,
 * createShare, revokeShare).
 *
 * Le jeton en clair n'est retourné qu'à la création (D5 : en base, SHA-256).
 * La révocation publie sur Redis (`share:revoked:<shareId>`) pour la coupure
 * à chaud des connexions WS (protocole WS §5.2).
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { requireDocument, requireUser, routeParams } from "../lib/guard.js";
import { conflict, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { shareToken, tokenHash } from "../lib/ids.js";
import {
  countShares,
  createShare,
  findShareById,
  listShares,
  revokeShare,
  type ShareRow,
} from "../db/queries/shares.js";

const MAX_SHARES_PER_DOCUMENT = 50;

const CreateBody = z.object({
  role: z.enum(["read", "write"]),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});

function shareJson(s: ShareRow) {
  return {
    id: s.id,
    documentId: s.document_id,
    role: s.role,
    expiresAt: s.expires_at ? s.expires_at.toISOString() : null,
    revokedAt: s.revoked_at ? s.revoked_at.toISOString() : null,
    createdAt: s.created_at.toISOString(),
    lastUsedAt: s.last_used_at ? s.last_used_at.toISOString() : null,
  };
}

export async function shareRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool, redis } = deps;

  /* ------------------------------------------------------- list shares */
  app.get("/api/documents/:id/shares", async (request) => {
    const user = await requireUser(deps, request);
    await requireDocument(deps, user.userId, routeParams<{ id: string }>(request).id);
    const shares = await listShares(pool, routeParams<{ id: string }>(request).id);
    return shares.map(shareJson);
  });

  /* ------------------------------------------------------ create share */
  app.post("/api/documents/:id/shares", async (request, reply) => {
    const user = await requireUser(deps, request);
    await requireDocument(deps, user.userId, routeParams<{ id: string }>(request).id);
    const body = parse(CreateBody, request.body ?? {});

    const active = await countShares(pool, routeParams<{ id: string }>(request).id);
    if (active >= MAX_SHARES_PER_DOCUMENT) {
      throw conflict(`Limite de ${MAX_SHARES_PER_DOCUMENT} partages atteinte`);
    }

    const token = shareToken();
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    const share = await createShare(pool, {
      documentId: routeParams<{ id: string }>(request).id,
      createdBy: user.userId,
      tokenHash: tokenHash(token),
      role: body.role,
      expiresAt,
    });

    const base = new URL(config.PUBLIC_URL);
    return reply.status(201).send({
      ...shareJson(share),
      token,
      url: `${base.origin}/s/${token}`,
    });
  });

  /* ----------------------------------------------------- revoke share */
  app.delete("/api/documents/:id/shares/:shareId", async (request, reply) => {
    const user = await requireUser(deps, request);
    await requireDocument(deps, user.userId, routeParams<{ id: string }>(request).id);

    // 404 si partage inconnu ou rattaché à un autre document.
    const existing = await findShareById(pool, routeParams<{ shareId: string }>(request).shareId);
    if (!existing || existing.document_id !== routeParams<{ id: string }>(request).id) throw notFound("Partage introuvable");
    // Idempotence : une seconde révocation répond 204 sans effet.
    await revokeShare(pool, routeParams<{ shareId: string }>(request).shareId);
    await redis.publish(`share:revoked:${routeParams<{ shareId: string }>(request).shareId}`, "1");
    return reply.status(204).send();
  });
}