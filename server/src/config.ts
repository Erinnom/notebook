/**
 * config.ts — lecture de l'environnement (zod).
 *
 * Aligné sur `.env.example` (racine) et les variables fournies par
 * `docker-compose.yml` au service `server`. Aucun secret n'est journalisé.
 */

import { z } from "zod";

function isUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** URL publique (origines autorisées par défaut + construction des `url` de partage). */
  PUBLIC_URL: z.string().refine(isUrl, "PUBLIC_URL doit être une URL").default("http://localhost:3000"),
  /** Origines WebSocket autorisées, séparées par des espaces. Vide = origine de PUBLIC_URL. */
  ALLOWED_ORIGINS: z.string().default(""),
  DATABASE_URL: z.string().min(1, "DATABASE_URL requis"),
  REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
  CSRF_SECRET: z.string().min(1, "CSRF_SECRET requis").default("change-me-csrf-secret-32-bytes-min"),
  SESSION_TTL_SEC: z.coerce.number().int().positive().default(2_592_000),
  ARGON2_MEMORY_COST: z.coerce.number().int().min(1024).default(65_536),
  ARGON2_TIME_COST: z.coerce.number().int().min(1).default(3),
  ARGON2_PARALLELISM: z.coerce.number().int().min(1).default(4),
  /** Images distantes au rendu : autoriser `http:` en plus de `https:`
   *  (défaut : https uniquement). Trappe de test (serveur node:http local). */
  REMOTE_IMAGE_ALLOW_HTTP: z.stringbool().default(false),
  /** Images distantes au rendu : autoriser les adresses privé/boucle/liens-
   *  local (contrôle SSRF, render/remote-images.ts). Trappe de test. */
  REMOTE_IMAGE_ALLOW_PRIVATE: z.stringbool().default(false),
  RENDER_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  RENDER_MAX_INPUT_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024),
  RENDER_MAX_OUTPUT_BYTES: z.coerce.number().int().positive().default(64 * 1024 * 1024),
  RENDER_MAX_PAGES: z.coerce.number().int().positive().default(400),
  RATE_LIMIT_WINDOW_SEC: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(600),
  /** Serveur LanguageTool (décision D19) : proxy côté server — le navigateur
   *  ne parle QU'à cette origine. En compose : réseau interne `spellcheck`
   *  sans sortie Internet (air-gap). Injoignable → dégradation silencieuse
   *  (`available: false`), jamais d'erreur pour l'utilisateur. */
  LANGUAGETOOL_URL: z.string().min(1).default("http://languagetool:8010"),
  /** Délai maximum d'une vérification d'orthographe (ms). Au-delà : la
   *  vérification est déclarée indisponible (l'édition continue). 15 s : le
   *  PREMIER check après démarrage de LT charge les modèles (7 s+ mesurés) et
   *  les gros textes sont plus lents. */
  SPELLCHECK_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  UPLOADS_DIR: z.string().min(1).default("/uploads"),
  RESULTS_DIR: z.string().min(1).default("/results"),
  /** Racine de la SPA buildée servie en statique (image Docker : /app/public). */
  STATIC_DIR: z.string().default(""),
  /** SSO OIDC (décision D25) — activé quand OIDC_ISSUER_URL ET OIDC_CLIENT_ID
   *  sont renseignés. La configuration se fait PAR VARIABLE D'ENVIRONNEMENT
   *  (décision utilisateur 2026-12-22) ; le panneau d'administration se contente
   *  d'afficher l'état. Détection : <issuer>/.well-known/openid-configuration. */
  OIDC_ISSUER_URL: z.string().default(""),
  OIDC_CLIENT_ID: z.string().default(""),
  /** Client confidentiel : secret envoyé au token endpoint. Vide = client public. */
  OIDC_CLIENT_SECRET: z.string().default(""),
  /** Scopes demandés à l'autorisation (openid obligatoire). */
  OIDC_SCOPES: z.string().default("openid email profile"),
  /** URI de rappel enregistrée chez l'IdP. Vide = PUBLIC_URL + /api/auth/oidc/callback. */
  OIDC_REDIRECT_URI: z.string().default(""),
});

export type Config = z.infer<typeof EnvSchema>;

/** Origines autorisées pour l'upgrade WS : ALLOWED_ORIGINS, sinon l'origine de PUBLIC_URL. */
export function allowedOrigins(config: Config): string[] {
  const explicit = config.ALLOWED_ORIGINS.split(/\s+/).map((s) => s.trim()).filter((s) => s.length > 0);
  if (explicit.length > 0) return explicit;
  try {
    return [new URL(config.PUBLIC_URL).origin];
  } catch {
    return [];
  }
}

/** SSO OIDC activé : issuer ET client id renseignés (décision D25). */
export function oidcEnabled(config: Config): boolean {
  return config.OIDC_ISSUER_URL.trim() !== "" && config.OIDC_CLIENT_ID.trim() !== "";
}

/** URI de rappel par défaut : PUBLIC_URL + /api/auth/oidc/callback. */
export function oidcRedirectUri(config: Config): string {
  if (config.OIDC_REDIRECT_URI.trim() !== "") return config.OIDC_REDIRECT_URI.trim();
  const base = new URL(config.PUBLIC_URL);
  return new URL("/api/auth/oidc/callback", base.origin).toString();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Configuration invalide — ${issues}`);
  }
  return parsed.data;
}