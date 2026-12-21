/**
 * Tests du proxy d'orthographe LanguageTool (décision D19).
 *
 * - dégradation gracieuse : LanguageTool injoignable → 200 `available: false`
 *   (jamais de 5xx — l'édition continue sans correction) ;
 * - succès : mapping des matches LT (severité, suggestions, tri, écho langue)
 *   via un stub node:http qui imite `POST /v2/check` ;
 * - validations : texte borné, langue, authentification ;
 * - route invité `/api/s/:token/spellcheck` (jeton = preuve, D17/D19).
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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

interface SpellcheckJson {
  available: boolean;
  language: string;
  matches: Array<{
    from: number;
    to: number;
    severity: "error" | "warning";
    message: string;
    replacements: string[];
  }>;
}

describe("proxy d'orthographe LanguageTool", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let alice: Session;

  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
  });

  afterAll(async () => {
    await stopTestEnv(env);
  });

  beforeEach(async () => {
    await truncateAll(env.pool);
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
  });

  it("dégradation gracieuse : LanguageTool injoignable → available false", async () => {
    // Configuration par défaut : http://languagetool:8010 — hôte inexistant
    // dans l'environnement de test → fetch en échec → dégradation silencieuse.
    const res = await apiCall(app, "POST", "/api/spellcheck", {
      session: alice,
      body: { text: "bonjour" },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as SpellcheckJson;
    expect(json.available).toBe(false);
    expect(json.matches).toEqual([]);
  });

  it("succès : mapping des matches LT (sévérités, suggestions, tri)", async () => {
    // Stub node:http imitant LanguageTool `POST /v2/check` (urlencoded —
    // le HTTPServer embarqué de LT 6.8 ne parse pas le multipart).
    let sawUrlencoded = false;
    let sawLanguage = false;
    const stub: Server = createServer((request, response) => {
      sawUrlencoded = (request.headers["content-type"] ?? "").startsWith(
        "application/x-www-form-urlencoded",
      );
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        // Le corps urlencoded porte `language` (LT 6.8 exige ce nom —
        // `languageCode` seul est rejeté).
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        sawLanguage = params.get("language") === "fr";
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            language: { code: "fr", name: "French" },
            matches: [
              {
                // Structure réelle de LT 6.8 : FR_SPELLING_RULE (plus de
                // MORFOLOGIK_*), issueType + category.
                offset: 20,
                length: 6,
                message: "Faute de frappe possible trouvée.",
                replacements: [{ value: "bonjour" }, { value: "bonjour!" }],
                rule: {
                  id: "FR_SPELLING_RULE",
                  issueType: "misspelling",
                  category: { id: "TYPOS", name: "Faute de frappe possible" },
                },
              },
              {
                offset: 3,
                length: 4,
                message: "Accord sujet-verbe",
                replacements: Array.from({ length: 8 }, (_, i) => ({ value: `sugg${i}` })),
                rule: {
                  id: "FR_ACCORD_SV",
                  issueType: "grammar",
                  category: { id: "GRAMMAR", name: "Grammaire" },
                },
              },
              {
                // Match dégénéré (offset/length absents) : ignoré.
                message: "Sans position",
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    const port = (stub.address() as AddressInfo).port;

    const stubEnv = await startTestEnv({ LANGUAGETOOL_URL: `http://127.0.0.1:${port}` });
    try {
      const stubAlice = await registerSession(stubEnv.app, "stub@test.local", "stub-password-1", "Stub");
      const res = await apiCall(stubEnv.app, "POST", "/api/spellcheck", {
        session: stubAlice,
        body: { text: "le chat bonjoure" },
      });
      expect(res.statusCode).toBe(200);
      expect(sawUrlencoded).toBe(true);
      expect(sawLanguage).toBe(true);
      const json = res.json() as SpellcheckJson;
      expect(json.available).toBe(true);
      expect(json.language).toBe("fr");
      // Tri par position + match dégénéré écarté.
      expect(json.matches).toHaveLength(2);
      expect(json.matches[0]).toMatchObject({ from: 3, to: 7, severity: "warning" });
      // Suggestions plafonnées à 5.
      expect(json.matches[0]!.replacements).toHaveLength(5);
      expect(json.matches[1]).toMatchObject({
        from: 20,
        to: 26,
        severity: "error",
        replacements: ["bonjour", "bonjour!"],
      });
    } finally {
      await stopTestEnv(stubEnv);
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  });

  it("validations : texte borné, langue invalide, sans session", async () => {
    const tropGrand = await apiCall(app, "POST", "/api/spellcheck", {
      session: alice,
      body: { text: "a".repeat(200_001) },
    });
    expect(tropGrand.statusCode).toBe(400);

    const langueInvalide = await apiCall(app, "POST", "/api/spellcheck", {
      session: alice,
      body: { text: "bonjour", language: "fr; rm -rf /" },
    });
    expect(langueInvalide.statusCode).toBe(400);

    // Sans session : le gate CSRF passe (cookie bootstrap), puis requireUser
    // rejette l'appelant anonyme → 401 (convention des routes authentifiées).
    const boot = await bootCsrf(app);
    const sansSession = await apiCall(app, "POST", "/api/spellcheck", {
      headers: { cookie: `_csrf=${boot.csrfValue}`, "x-csrf-token": boot.csrf },
      body: { text: "bonjour" },
    });
    expect(sansSession.statusCode).toBe(401);
  });

  it("invité : /api/s/:token/spellcheck (jeton = preuve, dégradation)", async () => {
    // Projet + document (resolveGuestShare exige un projet peuplé) + partage.
    const project = await apiCall(app, "POST", "/api/projects", {
      session: alice,
      body: { name: "Partagé" },
    });
    expect(project.statusCode).toBe(201);
    const projectId = (project.json() as { id: string }).id;
    const doc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc", projectId },
    });
    expect(doc.statusCode).toBe(201);
    const share = await apiCall(app, "POST", `/api/projects/${projectId}/shares`, {
      session: alice,
      body: { role: "write" },
    });
    expect(share.statusCode).toBe(201);
    const token = (share.json() as { token: string }).token;

    const res = await apiCall(app, "POST", `/api/s/${token}/spellcheck`, {
      body: { text: "bonjour" },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as SpellcheckJson;
    expect(json.available).toBe(false); // LT injoignable en test → dégradation.

    // Jeton inconnu → 404 (la résolutionShare rejette d'abord).
    const inconnu = await apiCall(app, "POST", "/api/s/token-inconnu-0000000000000000000/spellcheck", {
      body: { text: "bonjour" },
    });
    expect(inconnu.statusCode).toBe(404);
  });
});