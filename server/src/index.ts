/**
 * index.ts — entrée du server : migrations, dépendances, Fastify, Hocuspocus,
 * arrêt gracieux. Un seul process sert l'API, la SPA et le WS /collab
 * (docker-compose : services `server`), conformément à contracts/.
 */

import { existsSync } from "node:fs";
import { createServer as httpCreateServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { buildApp } from "./app.js";
import { createCollab } from "./collab/hocuspocus.js";
import { loadConfig } from "./config.js";
import { runMigrations } from "./db/migrate.js";
import type { AppDeps } from "./deps.js";
import { createRenderQueue, startRenderPersistence } from "./render/queue.js";

/** Répertoire des migrations : MIGRATIONS_DIR, sinon `../migrations` (valable
 *  depuis `src/index.ts` comme depuis `dist/index.js`). */
function resolveMigrationsDir(): string {
  if (process.env.MIGRATIONS_DIR) return process.env.MIGRATIONS_DIR;
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
}

/** SPA : STATIC_DIR si défini et existant, sinon `../../web/dist` (dev). */
function resolveStaticDir(staticDir: string): string | null {
  if (staticDir && existsSync(staticDir)) return staticDir;
  const devDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  return existsSync(devDist) ? devDist : null;
}

async function main(): Promise<void> {
  const config = loadConfig();

  /* ------------------------------------------------------ base de données */
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const applied = await runMigrations(pool, resolveMigrationsDir());
  if (applied.length > 0) {
    console.log(`[server] migrations appliquées : ${applied.join(", ")}`);
  }

  /* --------------------------------------------------------------- Redis */
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
  const { queue, queueEvents, connection: queueConnection } = createRenderQueue(config.REDIS_URL);
  const stopPersistence = startRenderPersistence(queueEvents, pool, config);

  /* -------------------------------------------------------------- deps */
  const deps: AppDeps = {
    config,
    pool,
    redis,
    queue,
    queueEvents,
    hocuspocus: null, // rempli juste après (le WS est monté sur le même http.Server).
  };

  /* ------------------------------------------------------------- collab */
  const collab = createCollab({ config, pool, redisUrl: config.REDIS_URL });
  deps.hocuspocus = collab.hocuspocus;

  /* --------------------------------------------------------------- HTTP */
  // Serveur HTTP unique partagé avec l'upgrade WebSocket /collab (décision D2).
  const app = await buildApp(deps, {
    staticDir: resolveStaticDir(config.STATIC_DIR),
    serverFactory: (handler) => httpCreateServer(handler),
  });

  collab.attachUpgrade(app.server);
  await app.listen({ port: config.PORT, host: "0.0.0.0" });
  const httpServer = app.server;
  console.log(`[server] API + SPA + WS /collab sur le port ${config.PORT}`);

  /* ---------------------------------------------------- arrêt gracieux */
  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] ${signal} — arrêt gracieux`);

    const hardExit = setTimeout(() => process.exit(1), 15_000);
    hardExit.unref();

    try {
      await collab.stop(); // connexions WS fermées, stores flushés.
      stopPersistence();
      await app.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await queue.close();
      await queueEvents.close();
      await queueConnection.quit().catch(() => undefined);
      await redis.quit().catch(() => undefined);
      await pool.end();
      clearTimeout(hardExit);
      process.exit(0);
    } catch (error) {
      console.error("[server] erreur à l'arrêt :", error);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}

main().catch((error) => {
  console.error("[server] démarrage impossible :", error);
  process.exit(1);
});
