/**
 * app.ts — construction de l'application Fastify (API + SPA statique).
 *
 * Ordre des plug-ins : cookie → csrf-protection → rate-limit → multipart →
 * static, puis hook CSRF (double-submit, hors invités `/api/s/*`), puis les
 * modules de routes, puis le repli SPA. `buildApp` est pur (aucun singleton) :
 * les tests l'instancient avec leurs propres dépendances.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import cookie from "@fastify/cookie";
import csrfProtection from "@fastify/csrf-protection";
import fastifyMultipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import type { AppDeps } from "./deps.js";
import { registerErrorHandlers } from "./lib/errors.js";
import { adminRoutes } from "./routes/admin.js";
import { assetRoutes } from "./routes/assets.js";
import { authRoutes } from "./routes/auth.js";
import { documentRoutes } from "./routes/documents.js";
import { guestRoutes } from "./routes/guest.js";
import { healthRoutes } from "./routes/health.js";
import { oidcRoutes } from "./routes/oidc.js";
import { projectRoutes } from "./routes/projects.js";
import { renderRoutes } from "./routes/render.js";
import { shareRoutes } from "./routes/shares.js";
import { spellcheckRoutes } from "./routes/spellcheck.js";
import { userRoutes } from "./routes/users.js";

export interface BuildAppOptions {
  /** Racine de la SPA buildée (null/absente → pas de service statique). */
  staticDir?: string | null;
  /** Journaux activés (défaut : false en test, true sinon). */
  logger?: boolean;
  /**
   * Fabrique le `http.Server` sous-jacent (index.ts : serveur partagé avec
   * l'upgrade WebSocket /collab). Défaut : celui créé par Fastify.
   */
  serverFactory?: (
    handler: (req: IncomingMessage, res: ServerResponse) => void,
  ) => import("node:http").Server;
}

/** Méthodes exigeant un jeton CSRF (les GET sont sûrs par nature). */
const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export async function buildApp(
  deps: AppDeps,
  opts: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const { config } = deps;
  const isTest = config.NODE_ENV === "test";

  const app = Fastify({
    // Caddy est en face : IP client réelle pour le rate limiting.
    trustProxy: true,
    // Le rendu accepte jusqu'à 2 Mio de markdown ; marge pour l'en-tête.
    bodyLimit: 3 * 1024 * 1024,
    logger: opts.logger ?? !isTest,
    disableRequestLogging: isTest,
    ...(opts.serverFactory ? { serverFactory: opts.serverFactory } : {}),
  });

  /* ------------------------------------------------------------ plug-ins */

  await app.register(cookie);

  await app.register(csrfProtection, {
    cookieKey: "_csrf",
    // Le jeton est dérivé de ce secret via HMAC ; le cookie doit être lisible
    // par le client (double-submit), d'où httpOnly:false.
    cookieOpts: { path: "/", httpOnly: false, sameSite: "lax", secure: true },
    csrfOpts: { hmacKey: config.CSRF_SECRET },
  });

  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_MAX,
    timeWindow: config.RATE_LIMIT_WINDOW_SEC * 1000,
    keyGenerator: (request) => request.ip,
    // Deux exemptions du quota global (observées en Phase 3, E2E navigateur) :
    // 1. ressources statiques (assets hashés, maxAge 30 jours) : sinon une
    //    charge de pages épuise le budget et sert un 429 sur les modules de la
    //    SPA eux-mêmes (worker pdfjs-dist) ;
    // 2. le polling de statut de rendu D7 `GET …/renders/{jobId}` : le front le
    //    police à 200 ms (rapide) / 1 s (fidèle) avec plafond (40/120 essais),
    //    soit ~300 req/min à 200 ms — au-delà du quota 120/min, alors que le
    //    contrat (openapi) ne définit PAS de 429 sur ce endpoint. L'exemption
    //    préserve le budget pour les mutations (POST render, auth, documents).
    allowList: (request) =>
      request.url.startsWith("/assets/") ||
      (request.method === "GET" && /\/renders\/[^/]+\/?$/.test(request.url)),
    addHeaders: {
      "x-ratelimit-limit": true,
      "x-ratelimit-remaining": true,
      "x-ratelimit-reset": true,
    },
  });

  await app.register(fastifyMultipart, {
    limits: {
      fileSize: 5 * 1024 * 1024, // data-model §3 : 5 MiB/image
      files: 10, // data-model §3 : 10 fichiers/téléversement
      fields: 20,
      parts: 32,
      headerPairs: 2000,
    },
  });

  const staticDir = opts.staticDir ?? null;
  if (staticDir && existsSync(staticDir)) {
    await app.register(fastifyStatic, {
      root: staticDir,
      wildcard: true,
      // Audit Phase 4 F1 : index:false + joker faisait renvoyer 403 sur
      // GET / (le plugin ne bascule en notFound qu'à l'ENOENT). On sert
      // explicitement index.html ; les routes SPA profondes (/dashboard…)
      // restent au repli notFoundHandler ci-dessous.
      index: ["index.html"],
      maxAge: "30d",
    });

    /* index.html DOIT se revalider à chaque chargement : c'est elle qui
       pointe vers le bundle hashé. Avec le maxAge 30j ci-dessus, un
       navigateur qui a déjà visité le site gardait l'ANCIEN index.html
       (et donc l'ancien bundle) des semaines après un déploiement — les
       correctifs n'arrivaient jamais sans Ctrl+Shift+R (constat 2026-12-20,
       bug « note de bas de page »). `no-cache` = revalidation systématique
       (ETag/Last-Modified → 304, très bon marché) ; les /assets/ hashés,
       eux, restent en 30d sans risque. Le hook onSend s'applique APRÈS
       les en-têtes posés par fastifyStatic (et couvre aussi tout .html). */
    app.addHook("onSend", async (request, reply) => {
      const url = request.url.split("?")[0] ?? request.url;
      if (url === "/" || url === "" || url.endsWith(".html")) {
        reply.header("cache-control", "no-cache");
      }
    });
  }

  /* -------------------------------------------------------------- CSRF */
  // Double-submit : secret aléatoire en cookie `_csrf`, jeton dérivé (HMAC
  // avec CSRF_SECRET) renvoyé dans l'en-tête `x-csrf-token` de chaque réponse
  // /api/* — le client le met en cache (convention FRONT web/src/api/client.ts).
  // Les invités `/api/s/*` sont exclus : le jeton de partage est la preuve.
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/")) return;
    if (request.url.startsWith("/api/s/")) return;
    // Invité muni d'un jeton de partage : le jeton EST la preuve (double-submit
    // inutile — aucune session). Concerne les mutations d'images hors /api/s/*
    // (upload, renommage, suppression — voir routes/assets.ts).
    const shareHeader = request.headers["x-share-token"];
    if (typeof shareHeader === "string" && shareHeader.length > 0) return;

    const token = reply.generateCsrf();
    reply.header("x-csrf-token", token);

    if (MUTATING_METHODS.has(request.method)) {
      await app.csrfProtection(request, reply, () => undefined);
    }
  });

  /* ------------------------------------------------------------- routes */

  await registerErrorHandlers(app);
  await healthRoutes(app, deps);
  await authRoutes(app, deps);
  await oidcRoutes(app, deps);
  await adminRoutes(app, deps);
  await userRoutes(app, deps);
  await projectRoutes(app, deps);
  await documentRoutes(app, deps);
  await shareRoutes(app, deps);
  await assetRoutes(app, deps);
  await renderRoutes(app, deps);
  await spellcheckRoutes(app, deps);
  await guestRoutes(app, deps);

  /* ------------------------------------------------------- repli SPA */

  const spaIndex = staticDir ? path.join(staticDir, "index.html") : null;
  app.setNotFoundHandler(async (request, reply) => {
    if (
      request.method === "GET" &&
      !request.url.startsWith("/api/") &&
      !request.url.startsWith("/collab") &&
      spaIndex
    ) {
      const html = await readFile(spaIndex).catch(() => null);
      if (html) {
        return reply
          .header("Content-Type", "text/html; charset=utf-8")
          .header("Cache-Control", "no-cache")
          .send(html);
      }
    }
    return reply.status(404).send({ error: { code: "not_found", message: "Introuvable" } });
  });

  await app.ready();
  return app;
}
