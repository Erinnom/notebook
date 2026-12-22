/**
 * test/admin.test.ts — administration de l'instance (décision D24) :
 *  - le PREMIER compte créé (instance vide) est L'administrateur ;
 *  - GET /api/admin/status : état public (instance vide, inscription, SSO) ;
 *  - bascule de l'inscription : désactivée → 403 à l'inscription, activée → 201 ;
 *  - les routes /api/admin/* exigent un admin (403 sinon) ;
 *  - liste des comptes, (ré)initialisation de mot de passe, suppression de
 *    compte (cascade + garde « dernier admin » + garde auto-suppression).
 *
 * Conteneurs réels (nb-pg / nb-redis) via la fixture partagée.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  apiCall,
  bootCsrf,
  registerSession,
  startTestEnv,
  stopTestEnv,
  truncateAll,
  type Session,
  type TestEnv,
} from "./helpers.js";

/** En-tête(s) Set-Cookie normalisés en liste. */
function setCookieList(headers: Record<string, unknown>): string[] {
  const raw = headers["set-cookie"];
  if (Array.isArray(raw)) return raw as string[];
  return typeof raw === "string" ? [raw] : [];
}

let env: TestEnv;
let app: TestEnv["app"];
let pool: TestEnv["pool"];
let admin: Session;

beforeAll(async () => {
  env = await startTestEnv();
  app = env.app;
  pool = env.pool;
});

afterAll(async () => {
  await stopTestEnv(env);
});

beforeEach(async () => {
  await truncateAll(pool);
  admin = await registerSession(app, "admin@test.local", "admin-password-1", "Admin");
});

describe("administration de l'instance (D24)", () => {
  it("le premier compte créé est l'administrateur", async () => {
    const me = await apiCall(app, "GET", "/api/auth/me", { session: admin });
    expect(me.statusCode).toBe(200);
    expect(me.json().isAdmin).toBe(true);
  });

  it("GET /api/admin/status : état de l'instance", async () => {
    // Session admin → instance non vide, inscription ouverte, isAdmin.
    const res = await apiCall(app, "GET", "/api/admin/status", { session: admin });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.instanceEmpty).toBe(false);
    expect(body.registrationEnabled).toBe(true);
    expect(body.oidcEnabled).toBe(false);
    expect(body.isAdmin).toBe(true);

    // Sans session → isAdmin null (état public).
    const anon = await apiCall(app, "GET", "/api/admin/status");
    expect(anon.statusCode).toBe(200);
    expect(anon.json().isAdmin).toBeNull();
    expect(anon.json().instanceEmpty).toBe(false);
  });

  it("instance vide → status.instanceEmpty true (assistant /launchpad)", async () => {
    await truncateAll(pool);
    const res = await apiCall(app, "GET", "/api/admin/status");
    expect(res.statusCode).toBe(200);
    expect(res.json().instanceEmpty).toBe(true);
    expect(res.json().registrationEnabled).toBe(true);
  });

  it("bascule de l'inscription : PATCH renvoie l'état", async () => {
    const off = await apiCall(app, "PATCH", "/api/admin/settings", {
      session: admin,
      body: { registrationEnabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().registrationEnabled).toBe(false);

    const status = await apiCall(app, "GET", "/api/admin/status", { session: admin });
    expect(status.json().registrationEnabled).toBe(false);

    const on = await apiCall(app, "PATCH", "/api/admin/settings", {
      session: admin,
      body: { registrationEnabled: true },
    });
    expect(on.statusCode).toBe(200);
    expect(on.json().registrationEnabled).toBe(true);
  });

  it("inscription désactivée → 403 ; instance vide → inscription toujours ouverte", async () => {
    await apiCall(app, "PATCH", "/api/admin/settings", {
      session: admin,
      body: { registrationEnabled: false },
    });

    const boot = await apiCall(app, "GET", "/api/auth/me");
    const cookie = setCookieList(boot.headers).find((c) => c.startsWith("_csrf="))!.split(";")[0];
    const csrf = boot.headers["x-csrf-token"] as string;
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: { cookie, "x-csrf-token": csrf },
      payload: { email: "new@test.local", password: "new-password-12", pseudo: "New" },
    });
    expect(res.statusCode).toBe(403);

    // Instance VIDÉE (comme un lancement neuf) : l'inscription passe malgré la
    // clé « false » (priorité à l'assistant /launchpad).
    await truncateAll(pool);
    const boot2 = await bootCsrf(app);
    const res2 = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: { cookie: `_csrf=${boot2.csrfValue}`, "x-csrf-token": boot2.csrf },
      payload: { email: "first@test.local", password: "first-password-1", pseudo: "First" },
    });
    expect(res2.statusCode).toBe(201);
    expect(res2.json().isAdmin).toBe(true);
  });

  it("/api/admin/* : réservé à l'administrateur (403 sinon)", async () => {
    const user = await registerSession(app, "user@test.local", "user-password-1", "User");
    for (const [method, url] of [
      ["GET", "/api/admin/users"],
      ["PATCH", "/api/admin/settings"],
    ] as const) {
      const res = await apiCall(app, method, url, { session: user, body: { registrationEnabled: true } });
      expect(res.statusCode).toBe(403);
    }
    const del = await apiCall(app, "DELETE", `/api/admin/users/${user.userId}`, { session: user });
    expect(del.statusCode).toBe(403);
  });

  it("GET /api/admin/users : liste des comptes", async () => {
    await registerSession(app, "user@test.local", "user-password-1", "User");
    const res = await apiCall(app, "GET", "/api/admin/users", { session: admin });
    expect(res.statusCode).toBe(200);
    const users = res.json() as Array<{ email: string; isAdmin: boolean }>;
    expect(users).toHaveLength(2);
    expect(users.map((u) => u.email).sort()).toEqual(["admin@test.local", "user@test.local"]);
    expect(users.filter((u) => u.isAdmin)).toHaveLength(1);
  });

  it("POST /api/admin/users/{id}/password : (ré)initialisation puis connexion", async () => {
    const user = await registerSession(app, "user@test.local", "user-password-1", "User");
    const reset = await apiCall(app, "POST", `/api/admin/users/${user.userId}/password`, {
      session: admin,
      body: { password: "reset-password-123" },
    });
    expect(reset.statusCode).toBe(204);

    // Connexion anonyme → bootstrap CSRF (double-submit par design).
    const boot = await bootCsrf(app);
    const injectLogin = (password: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { cookie: `_csrf=${boot.csrfValue}`, "x-csrf-token": boot.csrf },
        payload: { email: "user@test.local", password },
      });

    // L'ancien mot de passe ne fonctionne plus.
    expect((await injectLogin("user-password-1")).statusCode).toBe(401);
    // Le nouveau fonctionne.
    expect((await injectLogin("reset-password-123")).statusCode).toBe(200);
  });

  it("DELETE /api/admin/users/{id} : suppression en cascade", async () => {
    const user = await registerSession(app, "user@test.local", "user-password-1", "User");
    // Le compte possède un document (projet par défaut créé à la demande).
    const doc = await apiCall(app, "POST", "/api/documents", {
      session: user,
      body: { title: "Doc à emporter" },
    });
    expect(doc.statusCode).toBe(201);

    const del = await apiCall(app, "DELETE", `/api/admin/users/${user.userId}`, { session: admin });
    expect(del.statusCode).toBe(204);

    // Compte et documents disparus.
    const me = await apiCall(app, "GET", "/api/auth/me", { session: user });
    expect(me.statusCode).toBe(401);
    const list = await apiCall(app, "GET", "/api/admin/users", { session: admin });
    expect((list.json() as unknown[])).toHaveLength(1);
  });

  it("DELETE /api/admin/users/{id} : pas soi-même, réservé aux admin", async () => {
    const self = await apiCall(app, "DELETE", `/api/admin/users/${admin.userId}`, { session: admin });
    expect(self.statusCode).toBe(409);

    // Un utilisateur classique ne peut rien supprimer.
    const user = await registerSession(app, "user@test.local", "user-password-1", "User");
    const delAdmin = await apiCall(app, "DELETE", `/api/admin/users/${admin.userId}`, { session: user });
    expect(delAdmin.statusCode).toBe(403);

    // Un utilisateur classique se supprime lui-même.
    const delSelf = await apiCall(app, "DELETE", `/api/admin/users/${user.userId}`, { session: admin });
    expect(delSelf.statusCode).toBe(204);
  });
});