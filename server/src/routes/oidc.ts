/**
 * routes/oidc.ts — SSO OIDC (décision D25).
 *
 * Flux authorization code + PKCE (S256), SANS dépendance externe
 * (server/src/lib/oidc.ts). La configuration se fait par variables
 * d'environnement (OIDC_ISSUER_URL, OIDC_CLIENT_ID, …) ; ces routes ne font
 * qu'exposer l'état et dérouler le flux.
 *
 * - GET /api/auth/oidc/config    → { enabled } (public — affiché au login).
 * - GET /api/auth/oidc/login     → 302 vers l'IdP ; état/PKCE/nonce dans un
 *                                  cookie httpOnly `nb_oidc` (10 min).
 * - GET /api/auth/oidc/callback  → échange du code, vérification de l'id_token,
 *                                  auto-provisioning du compte (création, ou
 *                                  rattachement si l'email correspond), session
 *                                  posée, 302 vers la page d'origine.
 *
 * Toute erreur de flux redirige vers /login?error=oidc (navigation navigateur,
 * pas de JSON d'erreur).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppDeps } from "../deps.js";
import { oidcEnabled, oidcRedirectUri, type Config } from "../config.js";
import { createSessionForUser, setSessionCookie } from "../auth/sessions.js";
import { sanitizePseudo } from "../lib/sanitize.js";
import {
  authorizationUrl,
  discover,
  exchangeCode,
  fetchUserinfo,
  pkcePair,
  randomToken,
  verifyIdToken,
  type OidcClientConfig,
  type OidcClaims,
} from "../lib/oidc.js";
import { createUser, findUserByEmail, findUserById } from "../db/queries/users.js";
import { attachIdentity, findIdentityBySubject } from "../db/queries/identities.js";
import { notFound } from "../lib/errors.js";

const OIDC_COOKIE = "nb_oidc";
const OIDC_COOKIE_MAX_AGE = 600; // 10 min — le temps d'une navigation IdP.

interface OidcCookie {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
}

function oidcClientConfig(config: Config): OidcClientConfig {
  return {
    issuerUrl: config.OIDC_ISSUER_URL.trim(),
    clientId: config.OIDC_CLIENT_ID.trim(),
    clientSecret: config.OIDC_CLIENT_SECRET,
    scopes: config.OIDC_SCOPES,
    redirectUri: oidcRedirectUri(config),
  };
}

/** Cible de redirection après connexion : interne uniquement (anti open-redirect). */
function safeNext(raw: unknown): string {
  if (typeof raw !== "string") return "/dashboard";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/dashboard";
  return raw;
}

function loginErrorReply(reply: FastifyReply, reason: string): FastifyReply {
  return reply.redirect(`/login?error=${reason}`);
}

/** Pseudo dérivé du profil fourni par l'IdP, sinon un identifiant lisible. */
function derivePseudo(claims: OidcClaims): string {
  const candidates = [claims.name, claims.preferred_username, claims.email?.split("@")[0]];
  for (const candidate of candidates) {
    const pseudo = sanitizePseudo(candidate ?? "");
    if (pseudo) return pseudo;
  }
  return `utilisateur-${claims.sub.slice(0, 8)}`;
}

export async function oidcRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { config, pool } = deps;

  /* ------------------------------------------------- état (public) */
  app.get("/api/auth/oidc/config", async () => {
    return { enabled: oidcEnabled(config) };
  });

  /* ----------------------------------------------------- login → IdP */
  app.get("/api/auth/oidc/login", async (request, reply) => {
    if (!oidcEnabled(config)) throw notFound("SSO non configuré");
    const client = oidcClientConfig(config);
    const discovery = await discover(client.issuerUrl);

    const state = randomToken();
    const nonce = randomToken();
    const { verifier, challenge } = pkcePair();
    const next = safeNext((request.query as { next?: string }).next);

    const cookie: OidcCookie = { state, nonce, verifier, next };
    reply.setCookie(OIDC_COOKIE, JSON.stringify(cookie), {
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: OIDC_COOKIE_MAX_AGE,
    });
    return reply.redirect(
      authorizationUrl(discovery, {
        clientId: client.clientId,
        redirectUri: client.redirectUri,
        scopes: client.scopes,
        state,
        nonce,
        codeChallenge: challenge,
      }),
    );
  });

  /* -------------------------------------------------- callback de l'IdP */
  app.get("/api/auth/oidc/callback", async (request, reply) => {
    if (!oidcEnabled(config)) throw notFound("SSO non configuré");
    const client = oidcClientConfig(config);
    const query = request.query as { code?: string; state?: string; error?: string };

    const rawCookie = request.cookies[OIDC_COOKIE];
    reply.clearCookie(OIDC_COOKIE, { path: "/", httpOnly: true, secure: true, sameSite: "lax" });

    if (query.error) return loginErrorReply(reply, "oidc");
    if (!rawCookie || typeof query.code !== "string" || query.code === "") {
      return loginErrorReply(reply, "oidc");
    }
    let cookie: OidcCookie;
    try {
      cookie = JSON.parse(rawCookie) as OidcCookie;
      if (typeof cookie.state !== "string" || typeof cookie.nonce !== "string") throw new Error("cookie invalide");
    } catch {
      return loginErrorReply(reply, "oidc");
    }
    if (typeof query.state !== "string" || query.state !== cookie.state) {
      return loginErrorReply(reply, "state");
    }

    let claims: OidcClaims;
    try {
      const discovery = await discover(client.issuerUrl);
      const tokens = await exchangeCode(discovery, client, query.code, cookie.verifier);
      claims = await verifyIdToken(discovery, client, tokens.idToken, cookie.nonce);
      // Email manquant dans l'id_token : repli userinfo (si configuré).
      if (!claims.email && tokens.accessToken) {
        const extra = await fetchUserinfo(discovery, tokens.accessToken);
        claims = { ...claims, ...extra, sub: claims.sub };
      }
    } catch {
      return loginErrorReply(reply, "oidc");
    }
    if (!claims.email) return loginErrorReply(reply, "noemail");

    /* --- provisionning : identité connue → connexion ; email connu →
     *     rattachement ; sinon création du compte (auto-provisioning). --- */
    const issuer = client.issuerUrl;
    const identity = await findIdentityBySubject(pool, issuer, claims.sub);
    let user = identity ? await findUserById(pool, identity.user_id) : null;
    if (!user) {
      const existing = await findUserByEmail(pool, claims.email);
      if (existing) {
        user = existing;
      } else {
        // Compte sans mot de passe local : la connexion passe par l'IdP.
        user = await createUser(pool, {
          email: claims.email,
          passwordHash: null,
          pseudo: derivePseudo(claims),
        });
      }
      await attachIdentity(pool, { userId: user.id, issuer, subject: claims.sub });
    }

    const token = await createSessionForUser(pool, config, user.id, request);
    setSessionCookie(reply, config, token);
    return reply.redirect(safeNext(cookie.next));
  });
}