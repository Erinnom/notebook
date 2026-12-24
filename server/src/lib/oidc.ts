/**
 * oidc.ts — client OIDC minimal, SANS dépendance externe (décision D25).
 *
 * Flux retenu : authorization code + PKCE (S256), response_type=code.
 * Couvre : découverte (/.well-known/openid-configuration, cache 1 h),
 * JWKS (cache 10 min), vérification de la signature RS256 de l'id_token
 * (node:crypto, import JWK), vérification des claims (iss/aud/exp/nonce).
 * Les algèmties autre que RS256 sont REFUSÉES (pas de « none », pas HS*).
 */

import { createHash, createPublicKey, createVerify, randomBytes } from "node:crypto";

export interface OidcClientConfig {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  redirectUri: string;
}

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

export interface OidcClaims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
}

interface Jwk {
  kty: string;
  kid?: string;
  use?: string;
  alg?: string;
  n: string;
  e: string;
}

const DISCOVERY_TTL_MS = 3_600_000; // 1 h
const JWKS_TTL_MS = 600_000; // 10 min

const discoveryCache = new Map<string, { at: number; doc: OidcDiscovery }>();
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Jeton aléatoire 256 bits, base64url (43 caractères) — state/nonce/PKCE. */
export function randomToken(): string {
  return base64url(randomBytes(32));
}

/** Pair PKCE : vérificateur + défi S256. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Récupère (et met en cache) la configuration découverte de l'issuer. */
export async function discover(issuerUrl: string): Promise<OidcDiscovery> {
  const cached = discoveryCache.get(issuerUrl);
  if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.doc;

  const wellKnown = issuerUrl.replace(/\/$/, "") + "/.well-known/openid-configuration";
  const response = await fetch(wellKnown);
  if (!response.ok) {
    throw new Error(`découverte OIDC : ${response.status} sur ${wellKnown}`);
  }
  const doc = (await response.json()) as OidcDiscovery;
  if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new Error("découverte OIDC : endpoints manquants");
  }
  discoveryCache.set(issuerUrl, { at: Date.now(), doc });
  return doc;
}

/** URL d'autorisation (parity avec le flow testé par l'IdP). */
export function authorizationUrl(
  discovery: OidcDiscovery,
  input: { clientId: string; redirectUri: string; scopes: string; state: string; nonce: string; codeChallenge: string },
): string {
  const url = new URL(discovery.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", input.scopes);
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/** Échange du code contre les jetons (token endpoint, client_secret_post + PKCE). */
export async function exchangeCode(
  discovery: OidcDiscovery,
  config: OidcClientConfig,
  code: string,
  codeVerifier: string,
): Promise<{ idToken: string; accessToken?: string }> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    code_verifier: codeVerifier,
  });
  if (config.clientSecret !== "") body.set("client_secret", config.clientSecret);

  const response = await fetch(discovery.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
  });
  if (!response.ok) {
    throw new Error(`token endpoint : ${response.status}`);
  }
  const json = (await response.json()) as { id_token?: string; access_token?: string };
  if (!json.id_token) throw new Error("token endpoint : id_token absent");
  return { idToken: json.id_token, accessToken: json.access_token };
}

/** Charge (et met en cache) les clés JWKS de l'issuer. */
async function jwks(jwksUri: string): Promise<Jwk[]> {
  const cached = jwksCache.get(jwksUri);
  if (cached && Date.now() - cached.at < JWKS_TTL_MS) return cached.keys;
  const response = await fetch(jwksUri);
  if (!response.ok) throw new Error(`jwks : ${response.status}`);
  const json = (await response.json()) as { keys?: Jwk[] };
  const keys = (json.keys ?? []).filter((k) => k.kty === "RSA" && typeof k.n === "string");
  jwksCache.set(jwksUri, { at: Date.now(), keys });
  return keys;
}

interface JwtParts {
  header: { alg?: string; kid?: string; typ?: string };
  payload: OidcClaims & { iss?: string; aud?: string | string[]; exp?: number; iat?: number; nonce?: string };
  signingInput: string;
  signature: Buffer;
}

function decodeJwt(jwt: string): JwtParts {
  const segments = jwt.split(".");
  if (segments.length !== 3) throw new Error("id_token : format invalide");
  const header = JSON.parse(Buffer.from(segments[0]!, "base64url").toString("utf8")) as JwtParts["header"];
  const payload = JSON.parse(Buffer.from(segments[1]!, "base64url").toString("utf8")) as JwtParts["payload"];
  return {
    header,
    payload,
    signingInput: `${segments[0]}.${segments[1]}`,
    signature: Buffer.from(segments[2]!, "base64url"),
  };
}

/**
 * Vérifie l'id_token : signature RS256 (JWK), iss, aud, exp, nonce.
 * Retourne les claims de l'utilisateur (sub + infos profil).
 */
export async function verifyIdToken(
  discovery: OidcDiscovery,
  config: OidcClientConfig,
  idToken: string,
  expectedNonce: string,
): Promise<OidcClaims> {
  const jwt = decodeJwt(idToken);
  if (jwt.header.alg !== "RS256") {
    throw new Error(`id_token : algorithme non supporté (${jwt.header.alg ?? "?"})`);
  }
  const keys = await jwks(discovery.jwks_uri);
  const candidates = keys.filter((k) => (jwt.header.kid ? k.kid === jwt.header.kid : true));
  let verified = false;
  for (const jwk of candidates) {
    try {
      const publicKey = createPublicKey({ key: jwk as object, format: "jwk" });
      const verifier = createVerify("RSA-SHA256");
      verifier.update(jwt.signingInput);
      if (verifier.verify(publicKey, jwt.signature)) {
        verified = true;
        break;
      }
    } catch {
      // clé invalide : on essaie la suivante.
    }
  }
  if (!verified) throw new Error("id_token : signature invalide");

  const claims = jwt.payload;
  if (claims.iss !== discovery.issuer && claims.iss !== discovery.issuer.replace(/\/$/, "")) {
    throw new Error("id_token : issuer inattendu");
  }
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.clientId)) throw new Error("id_token : audience inattendue");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) {
    throw new Error("id_token : expiré");
  }
  if (claims.nonce !== expectedNonce) throw new Error("id_token : nonce invalide");
  if (typeof claims.sub !== "string" || claims.sub === "") throw new Error("id_token : sub absent");
  return claims;
}

/** Complète le profil via l'userinfo endpoint (si l'email manque dans le jeton). */
export async function fetchUserinfo(
  discovery: OidcDiscovery,
  accessToken: string,
): Promise<Partial<OidcClaims>> {
  if (!discovery.userinfo_endpoint) return {};
  const response = await fetch(discovery.userinfo_endpoint, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!response.ok) return {};
  const json = (await response.json()) as Partial<OidcClaims>;
  return {
    sub: typeof json.sub === "string" ? json.sub : undefined,
    email: typeof json.email === "string" ? json.email : undefined,
    name: typeof json.name === "string" ? json.name : undefined,
    preferred_username: typeof json.preferred_username === "string" ? json.preferred_username : undefined,
  };
}

/** Purge des caches (tests). */
export function resetOidcCaches(): void {
  discoveryCache.clear();
  jwksCache.clear();
}