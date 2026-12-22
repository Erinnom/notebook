/**
 * test/helpers.ts — fixture partagée des tests BACKEND.
 *
 * Conteneurs réels : PostgreSQL (nb-pg) + Redis (nb-redis, base 15 dédiée aux
 * tests). Chaque fichier de test reçoit son propre environnement (répertoires
 * uploads/results temporaires, app Fastify isolée) ; la base est vidée entre
 * les fichiers et entre les tests.
 */

import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import type { InjectOptions, Response as InjectResponse } from "light-my-request";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { buildApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { runMigrations } from "../src/db/migrate.js";
import type { AppDeps } from "../src/deps.js";
import { createRenderQueue, startRenderPersistence } from "../src/render/queue.js";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://notebook:dev@localhost:5432/notebook";
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";

/** PNG 1×1 transparent (octets magiques valides, télébordable tel quel). */
export const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

export interface TestEnv {
  config: Config;
  pool: Pool;
  redis: Redis;
  app: FastifyInstance;
  deps: AppDeps;
  /** Répertoire temporaire racine (uploads/results/jobs). */
  tmpRoot: string;
  stop(): Promise<void>;
}

export async function startTestEnv(
  overrides: Record<string, string> = {},
): Promise<TestEnv> {
  const tmpRoot = await mkdtemp("/tmp/opencode/nb-test-");
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    CSRF_SECRET: "test-csrf-secret-0123456789abcdef",
    RATE_LIMIT_MAX: "1000000",
    RATE_LIMIT_WINDOW_SEC: "60",
    // Images distantes : le serveur node:http des tests est joint sur une
    // adresse privée (127.0.0.1) en http — trappes dédiées aux tests
    // (render/remote-images.ts, D15).
    REMOTE_IMAGE_ALLOW_HTTP: "true",
    REMOTE_IMAGE_ALLOW_PRIVATE: "true",
    UPLOADS_DIR: path.join(tmpRoot, "uploads"),
    RESULTS_DIR: path.join(tmpRoot, "results"),
    PUBLIC_URL: "http://localhost:3000",
    // Surcharges ponctuelles (ex. LANGUAGETOOL_URL vers un stub local).
    ...overrides,
  });

  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 5 });
  await runMigrations(pool, MIGRATIONS_DIR);
  await truncateAll(pool);

  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
  await redis.flushdb();

  const { queue, queueEvents, connection } = createRenderQueue(config.REDIS_URL);
  const stopPersistence = startRenderPersistence(queueEvents, pool, config);

  const deps: AppDeps = { config, pool, redis, queue, queueEvents, hocuspocus: null };
  const app = await buildApp(deps, { logger: false });

  return {
    config,
    pool,
    redis,
    app,
    deps,
    tmpRoot,
    async stop() {
      stopPersistence();
      await app.close();
      await queue.close();
      await queueEvents.close();
      await connection.quit().catch(() => undefined);
      await redis.quit().catch(() => undefined);
      await pool.end();
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

/** Arrêt complet d'un environnement de test (app, Redis, pool, tmp). */
export async function stopTestEnv(env: TestEnv): Promise<void> {
  await env.stop();
}

/** Vidage complet entre deux tests (tables du data-model). */
export async function truncateAll(pool: Pool): Promise<void> {
  await pool.query(
    "TRUNCATE TABLE render_jobs, assets, shares, sessions, documents, users, project_members, user_identities, settings CASCADE",
  );
}

/* ------------------------------------------------------------ injection */

export interface Session {
  /** Cookie complet à rejouer (nb_session + _csrf). */
  cookie: string;
  /** Jeton CSRF dérivé (en-tête x-csrf-token). */
  csrf: string;
  userId: string;
  email: string;
  pseudo: string;
}

function setCookieMap(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const raw = headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: Record<string, string> = {};
  for (const cookie of list) {
    const pair = cookie.split(";")[0] ?? "";
    const idx = pair.indexOf("=");
    if (idx > 0) out[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
  return out;
}

export interface CallOptions {
  session?: Session | null;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Injection HTTP avec session + CSRF automatiques (méthodes mutatrices). */
export function apiCall(
  app: FastifyInstance,
  method: string,
  url: string,
  opts: CallOptions = {},
): Promise<InjectResponse> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const upper = method.toUpperCase();
  if (opts.session) {
    headers["cookie"] = opts.session.cookie;
    if (upper !== "GET" && upper !== "HEAD") headers["x-csrf-token"] = opts.session.csrf;
  }
  const init: InjectOptions = { method: upper, url, headers };
  if (opts.body !== undefined) init.payload = opts.body as InjectOptions["payload"];
  return app.inject(init) as Promise<InjectResponse>;
}

/**
 * Bootstrap CSRF d'un client vierge : un GET initial obtient le cookie
 * `_csrf` (secret double-submit) et le jeton dérivé (en-tête `x-csrf-token`).
 * À rejouer sur la première requête mutatrice — sinon 403 par design (le 403
 * renvoie Set-Cookie + x-csrf-token, donc un retry aboutit).
 */
export async function bootCsrf(
  app: FastifyInstance,
): Promise<{ csrfValue: string; csrf: string }> {
  const boot = await apiCall(app, "GET", "/api/auth/me");
  const cookies = setCookieMap(boot.headers as Record<string, string | string[] | undefined>);
  const csrf = boot.headers["x-csrf-token"] as string;
  if (!cookies["_csrf"] || !csrf) {
    throw new Error(`bootstrap CSRF manquant (${boot.statusCode})`);
  }
  return { csrfValue: cookies["_csrf"], csrf };
}

/**
 * Crée un utilisateur et retourne sa session rejouable :
 * 1. GET /api/auth/me → cookie `_csrf` + jeton dérivé (en-tête) ;
 * 2. POST /api/auth/register avec cookie + jeton → session `nb_session`.
 */
export async function registerSession(
  app: FastifyInstance,
  email: string,
  password: string,
  pseudo: string,
): Promise<Session> {
  const boot = await bootCsrf(app);

  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    headers: { cookie: `_csrf=${boot.csrfValue}`, "x-csrf-token": boot.csrf },
    payload: { email, password, pseudo },
  });
  if (res.statusCode !== 201) throw new Error(`register ${res.statusCode} : ${res.body}`);
  const cookies = setCookieMap(res.headers as Record<string, string | string[] | undefined>);
  const user = res.json() as { id: string; email: string; pseudo: string };
  return {
    cookie: `nb_session=${cookies["nb_session"]}; _csrf=${boot.csrfValue}`,
    csrf: (res.headers["x-csrf-token"] as string) ?? boot.csrf,
    userId: user.id,
    email: user.email,
    pseudo: user.pseudo,
  };
}

/** Corps multipart/form-data minimal (un seul champ `file`, comme openapi). */
export function multipartBody(
  files: Array<{ filename: string; contentType: string; data: Buffer }>,
): { body: Buffer; contentType: string } {
  const boundary = `----nbtest${Math.random().toString(36).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const file of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      ),
    );
    chunks.push(file.data);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Attend `predicate` (polling) — échoue au-delà de `timeoutMs`. */
export async function until<T>(
  fn: () => T | Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 15_000,
  intervalMs = 120,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  for (;;) {
    last = await fn();
    if (predicate(last)) return last;
    if (Date.now() > deadline) throw new Error(`until : délai dépassé (${timeoutMs} ms)`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));