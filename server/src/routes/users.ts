/**
 * routes/users.ts — comptes utilisateurs accessibles à tout utilisateur
 * authentifié (hors administration, qui vit sous /api/admin/*).
 *
 * GET /api/users/search?q=… → recherche par pseudo OU email (typeahead
 * d'ajout de membre — décision utilisateur 2026-12-22, D26). Session
 * requise ; `q` de 3 à 64 caractères ; au plus 10 résultats
 * (id, email, pseudo — rien d'autre n'est exposé).
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../deps.js";
import { sessionPreHandler } from "../lib/guard.js";
import { parse } from "../lib/validate.js";
import { searchUsers } from "../db/queries/users.js";

const SearchQuery = z.object({
  q: z.string().trim().min(3).max(64),
});

export async function userRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { pool } = deps;

  app.get("/api/users/search", { preHandler: sessionPreHandler(deps) }, async (request) => {
    const { q } = parse(SearchQuery, request.query);
    const items = await searchUsers(pool, q);
    return { items };
  });
}