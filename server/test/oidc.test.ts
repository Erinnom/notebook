/**
 * test/oidc.test.ts — SSO OIDC (décision D25), IdP stub maison :
 *  - découverte (/.well-known/openid-configuration) + JWKS ;
 *  - GET /api/auth/oidc/config → état (désactivé sans env, activé avec) ;
 *  - GET /api/auth/oidc/login → 302 vers l'IdP (state/nonce/PKCE S256) ;
 *  - callback valide → compte créé (auto-provisioning), session posée,
 *    compte SANS mot de passe local (login par mot de passe → 401) ;
 *  - email déjà connu → l'identité est RATTACHÉE (pas de doublon) ;
 *  - state invalide / erreur IdP → redirection /login?error=… ;
 *  - la deuxième connexion (même sub) ne crée pas de nouveau compte.
 *
 * L'IdP stub est un serveur node:http + node:crypto (RS256) — aucune
 * dépendance externe.
 */

import { createHash, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import http from "node:http";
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

const CLIENT_ID = "notebook-test-client";
const CLIENT_SECRET = "notebook-test-secret";

/* ------------------------------------------------------------- IdP stub */

interface IdpIdentity {
  sub: string;
  email: string;
  name: string;
}

let keyPair: { publicKey: KeyObject; privateKey: KeyObject };
let jwk: Record<string, unknown>;
let issuer = "";
let baseUrl = "";
let idpServer: http.Server;
/** Identité fournie par l'IdP lors de la prochaine échange de code. */
let idpIdentity: IdpIdentity = { sub: "sub-alice", email: "sso-alice@test.local", name: "SSO Alice" };
/** Paramètres d'autorisation capturés à la dernière visite /authorize. */
let capturedAuth: { state: string; nonce: string; codeChallenge: string } | null = null;
/** Corps du token endpoint de la dernière requête /token (POST). */
let capturedTokenBody: URLSearchParams | null = null;

function startIdp(): Promise<string> {
  return new Promise((resolve) => {
    idpServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://stub");
      const json = (status: number, body: unknown): void => {
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(body));
      };

      if (url.pathname === "/.well-known/openid-configuration") {
        json(200, {
          issuer,
          authorization_endpoint: `${baseUrl}/authorize`,
          token_endpoint: `${baseUrl}/token`,
          jwks_uri: `${baseUrl}/jwks`,
        });
        return;
      }
      if (url.pathname === "/jwks") {
        json(200, { keys: [jwk] });
        return;
      }
      if (url.pathname === "/authorize") {
        capturedAuth = {
          state: url.searchParams.get("state") ?? "",
          nonce: url.searchParams.get("nonce") ?? "",
          codeChallenge: url.searchParams.get("code_challenge") ?? "",
        };
        json(200, { ok: true });
        return;
      }
      if (url.pathname === "/token" && req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          capturedTokenBody = new URLSearchParams(body);
          const now = Math.floor(Date.now() / 1000);
          const claims = {
            iss: issuer,
            aud: CLIENT_ID,
            sub: idpIdentity.sub,
            email: idpIdentity.email,
            name: idpIdentity.name,
            nonce: capturedAuth?.nonce ?? "",
            iat: now,
            exp: now + 300,
          };
          const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "stub-1" })).toString("base64url");
          const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
          const signingInput = `${header}.${payload}`;
          const sign = createSign("RSA-SHA256");
          sign.update(signingInput);
          const signature = sign.sign(keyPair.privateKey).toString("base64url");
          json(200, { id_token: `${signingInput}.${signature}`, token_type: "Bearer", expires_in: 300 });
        });
        return;
      }
      json(404, { error: "not_found" });
    });
    idpServer.listen(0, "127.0.0.1", () => {
      const port = (idpServer.address() as AddressInfo).port;
      baseUrl = `http://127.0.0.1:${port}`;
      issuer = baseUrl;
      resolve(baseUrl);
    });
  });
}

/* ------------------------------------------------------------- fixture */

let env: TestEnv;
let app: TestEnv["app"];
let pool: TestEnv["pool"];
let alice: Session;

const OIDC_ENV = () => ({
  OIDC_ISSUER_URL: issuer,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
});

beforeAll(async () => {
  keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  // Node 26 : createPublicKey(KeyObject) est capricieux — on exporte le JWK
  // directement depuis la clé publique.
  const exported = keyPair.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  jwk = { ...exported, kid: "stub-1", use: "sig", alg: "RS256" };
  await startIdp();
  env = await startTestEnv(OIDC_ENV());
  app = env.app;
  pool = env.pool;
  alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
});

afterAll(async () => {
  await stopTestEnv(env);
  await new Promise<void>((resolve) => idpServer.close(() => resolve()));
});

beforeEach(async () => {
  // Les comptes créés par les tests précédents sont purgés ; Alice (admin)
  // est recréée — l'instance n'est plus vide, l'OIDC reste actif.
  await truncateAll(pool);
  alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
  idpIdentity = { sub: "sub-alice", email: "sso-alice@test.local", name: "SSO Alice" };
  capturedAuth = null;
  capturedTokenBody = null;
});

/** En-tête(s) Set-Cookie normalisés en liste. */
function setCookieList(headers: Record<string, unknown>): string[] {
  const raw = headers["set-cookie"];
  if (Array.isArray(raw)) return raw as string[];
  return typeof raw === "string" ? [raw] : [];
}

/** Exécute le flux complet login → IdP → callback ; retourne la réponse callback. */
async function runOidcFlow(opts: { state?: string; code?: string; error?: string } = {}) {
  const login = await apiCall(app, "GET", "/api/auth/oidc/login");
  expect(login.statusCode).toBe(302);
  const oidcCookie = setCookieList(login.headers).find((c) => c.startsWith("nb_oidc="))?.split(";")[0];
  expect(oidcCookie).toBeDefined();

  // Le navigateur visiterait l'URL d'autorisation — on la fetche nous-mêmes :
  // l'IdP stub y capture state/nonce/PKCE (indispensables au callback).
  const location = login.headers.location as string;
  const authorizeRes = await fetch(location);
  expect(authorizeRes.ok).toBe(true);
  expect(capturedAuth).not.toBeNull();

  const state = opts.state ?? capturedAuth!.state;
  const code = opts.code ?? "code-123";
  const query = new URLSearchParams({ code, state });
  if (opts.error) query.set("error", opts.error);
  return apiCall(app, "GET", `/api/auth/oidc/callback?${query.toString()}`, {
    headers: { cookie: oidcCookie! },
  });
}

describe("SSO OIDC (D25)", () => {
  it("GET /api/auth/oidc/config : état activé (env renseigné)", async () => {
    const res = await apiCall(app, "GET", "/api/auth/oidc/config");
    expect(res.statusCode).toBe(200);
    expect(res.json().enabled).toBe(true);
  });

  it("GET /api/auth/oidc/login : 302 vers l'IdP avec state/nonce/PKCE", async () => {
    const login = await apiCall(app, "GET", "/api/auth/oidc/login");
    expect(login.statusCode).toBe(302);
    const location = login.headers.location as string;
    expect(location.startsWith(`${baseUrl}/authorize`)).toBe(true);
    const params = new URL(location).searchParams;
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe(CLIENT_ID);
    expect(params.get("redirect_uri")).toBe("http://localhost:3000/api/auth/oidc/callback");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).not.toBe("");
    expect(params.get("state")).not.toBe("");
    expect(params.get("nonce")).not.toBe("");
    expect(params.get("scope")).toContain("openid");
  });

  it("callback valide : compte créé, session posée, pas de mot de passe local", async () => {
    const res = await runOidcFlow();
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/dashboard");
    // Session posée.
    expect(setCookieList(res.headers).some((c) => c.startsWith("nb_session="))).toBe(true);

    // Compte créé par auto-provisioning (pseudo dérivé du nom).
    const users = await pool.query("SELECT email, pseudo, password_hash, is_admin FROM users");
    expect(users.rowCount).toBe(2); // Alice + SSO
    const sso = users.rows.find((r) => r.email === "sso-alice@test.local");
    expect(sso).toBeDefined();
    expect(sso!.pseudo).toBe("SSO Alice");
    expect(sso!.password_hash).toBeNull();
    expect(sso!.is_admin).toBe(false);

    // Identité rattachée.
    const identities = await pool.query("SELECT user_id FROM user_identities");
    expect(identities.rowCount).toBe(1);

    // Connexion par MOT DE PASSE impossible (compte SSO) — bootstrap CSRF
    // (mutation anonyme : double-submit par design, voir rights.test.ts).
    const boot = await bootCsrf(app);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { cookie: `_csrf=${boot.csrfValue}`, "x-csrf-token": boot.csrf },
      payload: { email: "sso-alice@test.local", password: "whatever-password-1" },
    });
    expect(login.statusCode).toBe(401);
  });

  it("deuxième connexion (même sub) : aucun nouveau compte", async () => {
    const first = await runOidcFlow();
    expect(first.statusCode).toBe(302);
    const second = await runOidcFlow();
    expect(second.statusCode).toBe(302);

    const users = await pool.query("SELECT count(*)::text AS n FROM users");
    expect(users.rows[0]!.n).toBe("2"); // Alice + SSO, pas de doublon.
    const identities = await pool.query("SELECT count(*)::text AS n FROM user_identities");
    expect(identities.rows[0]!.n).toBe("1");
  });

  it("email déjà connu : l'identité est rattachée au compte existant", async () => {
    // Compte local portant le même email que l'IdP.
    const local = await registerSession(app, "sso-alice@test.local", "local-password-1", "Alice Locale");
    const usersBefore = (await pool.query("SELECT count(*)::text AS n FROM users")).rows[0]!.n;

    const res = await runOidcFlow();
    expect(res.statusCode).toBe(302);

    // Pas de nouveau compte ; l'identité est attachée au compte LOCAL.
    const usersAfter = (await pool.query("SELECT count(*)::text AS n FROM users")).rows[0]!.n;
    expect(usersAfter).toBe(usersBefore);
    const localRow = (await pool.query("SELECT id FROM users WHERE email = $1", ["sso-alice@test.local"])).rows[0]!;
    const identity = (await pool.query("SELECT user_id FROM user_identities")).rows[0]!;
    expect(identity.user_id).toBe(localRow.id);
    void local;
  });

  it("state invalide → /login?error=state", async () => {
    const res = await runOidcFlow({ state: "mauvais-state" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/login?error=state");
  });

  it("erreur renvoyée par l'IdP → /login?error=oidc", async () => {
    const res = await runOidcFlow({ error: "access_denied" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/login?error=oidc");
  });

  it("callback sans cookie nb_oidc → /login?error=oidc", async () => {
    const res = await apiCall(app, "GET", "/api/auth/oidc/callback?code=x&state=y");
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/login?error=oidc");
  });

  it("next interne : la redirection après connexion respecte la cible", async () => {
    const login = await apiCall(app, "GET", "/api/auth/oidc/login?next=/doc/abc");
    expect(login.statusCode).toBe(302);
    const oidcCookie = setCookieList(login.headers).find((c) => c.startsWith("nb_oidc="))?.split(";")[0];
    expect(oidcCookie).toBeDefined();
    await fetch(login.headers.location as string); // visite /authorize (capture nonce)
    const res = await apiCall(app, "GET", `/api/auth/oidc/callback?code=x&state=${capturedAuth!.state}`, {
      headers: { cookie: oidcCookie! },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/doc/abc");
  });

  it("échange de code : le verifier PKCE et le client_secret atteignent le token endpoint", async () => {
    const res = await runOidcFlow();
    expect(res.statusCode).toBe(302);

    expect(capturedTokenBody).not.toBeNull();
    expect(capturedTokenBody!.get("grant_type")).toBe("authorization_code");
    expect(capturedTokenBody!.get("client_id")).toBe(CLIENT_ID);

    // PKCE : le verifier envoyé doit correspondre au challenge S256 de /authorize.
    const verifier = capturedTokenBody!.get("code_verifier");
    expect(verifier).toBeTruthy();
    const expectedChallenge = createHash("sha256").update(verifier!).digest("base64url");
    expect(capturedAuth!.codeChallenge).toBe(expectedChallenge);

    // client_secret_post : le secret est transmis quand il est configuré.
    expect(capturedTokenBody!.get("client_secret")).toBe(CLIENT_SECRET);
  });
});