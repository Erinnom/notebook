/**
 * test/rate-limit.test.ts — le rate-limit global s'applique aux mutations de
 * l'API mais exempte (allowList, Phase 3) :
 * 1. les assets statiques (bundle, worker pdfjs) ;
 * 2. le polling de statut de rendu D7 `GET …/renders/{jobId}`.
 * Aucun ne doit prendre un 429, même quand le quota API d'une IP est épuisé
 * (observé en E2E navigateur).
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppDeps } from "../src/deps.js";
import { startTestEnv, stopTestEnv, type TestEnv } from "./helpers.js";

describe("rate-limit : allowList assets + polling de statut", () => {
  let env: TestEnv;
  let app: TestEnv["app"];

  beforeAll(async () => {
    env = await startTestEnv();
    // Réécriture de l'environnement avec un quota bas pour déclencher les 429.
    const config = { ...env.config, RATE_LIMIT_MAX: 5 };
    const deps: AppDeps = { ...env.deps, config };
    // Une SPA minimale : index.html + un « asset » hashé.
    await mkdir(path.join(env.tmpRoot, "public", "assets"), { recursive: true });
    await writeFile(path.join(env.tmpRoot, "public", "index.html"), "<!doctype html><title>nb</title>");
    await writeFile(path.join(env.tmpRoot, "public", "assets", "app-abc123.js"), "console.log(1);");
    app = await buildApp(deps, { logger: false, staticDir: path.join(env.tmpRoot, "public") });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await stopTestEnv(env);
  });

  it("l'API est bornée : au-delà du quota → 429", async () => {
    let lastStatus = 0;
    for (let i = 0; i < 8; i += 1) {
      const res = await app.inject({ method: "GET", url: "/api/health" });
      lastStatus = res.statusCode;
    }
    expect(lastStatus).toBe(429);
  });

  it("les assets statiques sont exemptés : 429 impossible même quota épuisé", async () => {
    for (let i = 0; i < 8; i += 1) {
      const res = await app.inject({ method: "GET", url: "/assets/app-abc123.js" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
    }
  });

  it("le polling de statut D7 est exempté : il atteint la route (401 sans session), jamais 429", async () => {
    // Quota déjà épuisé par le premier test. Le statut `GET …/renders/{jobId}`
    // est allowListé : il atteint le handler → 401 (pas de session), pas 429.
    for (let i = 0; i < 8; i += 1) {
      const res = await app.inject({ method: "GET", url: "/api/documents/doc-1/renders/job-1" });
      expect(res.statusCode).toBe(401);
      expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
    }
    // Le résultat (…/result) n'est PAS exempté (téléchargement ponctuel) : il
    // prend bien le 429 du quota épuisé.
    const result = await app.inject({ method: "GET", url: "/api/documents/doc-1/renders/job-1/result" });
    expect(result.statusCode).toBe(429);
  });
});