/**
 * deps.ts — dépendances injectées dans les routes (testabilité : buildApp
 * reçoit tout, aucun singleton global).
 */

import type { Queue, QueueEvents } from "bullmq";
import type { Hocuspocus } from "@hocuspocus/server";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import type { Config } from "./config.js";

export interface AppDeps {
  config: Config;
  pool: Pool;
  /** Connexion Redis applicative (publication révocation + sonde de vie). */
  redis: Redis;
  /** File BullMQ « render » (producteur). */
  queue: Queue;
  /** Événements BullMQ (persistance render_jobs). */
  queueEvents: QueueEvents;
  /** Instance Hocuspocus (null en test API-only sans collab). */
  hocuspocus: Hocuspocus | null;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: import("./auth/sessions.js").SessionContext;
  }
}