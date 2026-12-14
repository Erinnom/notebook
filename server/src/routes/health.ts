/**
 * routes/health.ts — sonde de vie publique (openapi : health).
 *
 * Vérifie PostgreSQL (`SELECT 1`) et Redis (`PING`). any défaillance → 503
 * avec l'état de chaque dépendance (le contrat ne définit que 200 ; le 503
 * est la lecture naturelle pour la sonde Docker — voir REPORT-phase2.md).
 */

import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../deps.js";

export async function healthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { pool, redis } = deps;

  app.get("/api/health", async (_request, reply) => {
    const [db, redisOk] = await Promise.all([
      pool
        .query("SELECT 1")
        .then(() => "ok")
        .catch(() => "down"),
      redis
        .ping()
        .then((r) => (r === "PONG" ? "ok" : "down"))
        .catch(() => "down"),
    ]);

    const healthy = db === "ok" && redisOk === "ok";
    return reply
      .status(healthy ? 200 : 503)
      .header("Cache-Control", "no-store")
      .send({ status: healthy ? "ok" : "degraded", db, redis: redisOk });
  });
}
