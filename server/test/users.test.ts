/**
 * test/users.test.ts — GET /api/users/search (typeahead d'ajout de membre,
 * décision utilisateur 2026-12-22, D26) : recherche par pseudo OU email
 * (insensible à la casse), `q` ≥ 3 caractères, borné à 10 résultats,
 * champs limités à id/email/pseudo, 401 sans session, 400 si `q` trop court.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apiCall, registerSession, startTestEnv, stopTestEnv, type TestEnv } from "./helpers.js";

describe("GET /api/users/search", () => {
  let env: TestEnv;
  let alice: Awaited<ReturnType<typeof registerSession>>;

  beforeAll(async () => {
    env = await startTestEnv();
    alice = await registerSession(env.app, "alice@search.test", "alice-password-1", "Alice");
    await registerSession(env.app, "bob.search@other.test", "bob-password-1", "Bobby");
    await registerSession(env.app, "carol@search.test", "carol-pwd-12345", "Carol");
    await registerSession(env.app, "dave@search.test", "dave-password-1", "Zed");
  });

  afterAll(async () => {
    await stopTestEnv(env);
  });

  it("401 sans session", async () => {
    const res = await apiCall(env.app, "GET", "/api/users/search?q=ali");
    expect(res.statusCode).toBe(401);
  });

  it("400 si q fait moins de 3 caractères", async () => {
    const tooShort = await apiCall(env.app, "GET", "/api/users/search?q=al", { session: alice });
    expect(tooShort.statusCode).toBe(400);
    const missing = await apiCall(env.app, "GET", "/api/users/search", { session: alice });
    expect(missing.statusCode).toBe(400);
  });

  it("recherche par début de pseudo (insensible à la casse)", async () => {
    const res = await apiCall(env.app, "GET", "/api/users/search?q=ALI", { session: alice });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ id: string; email: string; pseudo: string }> };
    expect(body.items.map((u) => u.pseudo)).toContain("Alice");
    // Les champs exposés sont limités — pas de mot de passe ni de dates.
    for (const user of body.items) {
      expect(Object.keys(user).sort()).toEqual(["email", "id", "pseudo"]);
    }
  });

  it("recherche au MORSEAU du pseudo", async () => {
    const res = await apiCall(env.app, "GET", "/api/users/search?q=obb", { session: alice });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ pseudo: string }> };
    expect(body.items.map((u) => u.pseudo)).toContain("Bobby");
    expect(body.items.map((u) => u.pseudo)).not.toContain("Alice");
  });

  it("recherche par email (partiel, insensible à la casse)", async () => {
    const res = await apiCall(env.app, "GET", "/api/users/search?q=CAROL@", { session: alice });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ email: string }> };
    expect(body.items.map((u) => u.email)).toContain("carol@search.test");
  });

  it("aucune correspondance → liste vide (jamais 404)", async () => {
    const res = await apiCall(env.app, "GET", "/api/users/search?q=zzz", { session: alice });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: unknown[] }).items).toEqual([]);
  });

  it("borné à 10 résultats", async () => {
    // 12 comptes supplémentaires partageant le préfixe « lots» : la recherche
    // ne doit jamais remonter 10 entrées, même si 12 correspondent.
    for (let i = 0; i < 12; i += 1) {
      await registerSession(env.app, `lots-${i}@search.test`, "lots-password-1", `Lots${i}`);
    }
    const res = await apiCall(env.app, "GET", "/api/users/search?q=lots", { session: alice });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: unknown[] };
    expect(body.items.length).toBe(10);
  });

  it("les jokers SQL dans q sont échappés (pas d'erreur, résultats sains)", async () => {
    const res = await apiCall(env.app, "GET", "/api/users/search?q=%25%25z", { session: alice });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: unknown[] }).items).toEqual([]);
  });

  it("« _ » dans q est un UNDERSCORE littéral, pas un joker SQL", async () => {
    // Deux comptes se distinguent uniquement par « _ » : sans échappement
    // (_ = joker ILIKE) la recherche « alpha_x » remonterait LES DEUX.
    await registerSession(env.app, "alpha-x@search.test", "alpha-pwd-12345", "Alpha_X");
    await registerSession(env.app, "alphaax@search.test", "alpha2-pwd-12345", "AlphaAX");
    const res = await apiCall(env.app, "GET", "/api/users/search?q=alpha_x", { session: alice });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ pseudo: string }> };
    expect(body.items.map((u) => u.pseudo)).toEqual(["Alpha_X"]);
  });
});