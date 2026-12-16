/**
 * Client REST bas niveau : fetch + cookies de session + CSRF double-submit
 * + erreurs typées (`ApiError`).
 *
 * Authentification :
 * - Utilisateur : cookie HttpOnly `nb_session` (envoyé automatiquement,
 *   `credentials: 'same-origin'`).
 * - Invité : capability token dans le chemin (`/api/s/{token}/...`), aucun
 *   cookie ni CSRF requis (le jeton est la preuve) — géré par les appelants.
 *
 * CSRF (@fastify/csrf-protection, double-submit) :
 * - Les méthodes mutatives envoient l'en-tête `x-csrf-token`.
 * - Le jeton est capturé (en premier) depuis l'en-tête de réponse
 *   `x-csrf-token` s'il est présent, sinon depuis le cookie `_csrf` s'il est
 *   lisible (non HttpOnly).
 * - NOTE CONTRAT : openapi.yaml ne définit pas comment le SPA reçoit le jeton
 *   CSRF. Ce client est tolérant aux deux conventions usuelles ; à figer avec
 *   BACKEND en Phase 3 (voir REPORT-phase2.md).
 */

import { apiBaseUrl, csrfCookieName } from '../config';
import type { ErrorBody } from './types';

/** Erreur API typée : statut HTTP + code applicatif + message. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Vrai si l'erreur est une ApiError (garde typée pour les appelants). */
export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Message lisible d'une erreur quelconque (jamais de stacktrace à l'écran). */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

let cachedCsrfToken: string | null = null;

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return match[1] ?? null;
  }
}

function currentCsrfToken(): string | null {
  return cachedCsrfToken ?? readCookie(csrfCookieName);
}

/** Enregistre un jeton CSRF reçu dans une réponse (convention en-tête). */
export function rememberCsrfToken(token: string | null): void {
  cachedCsrfToken = token;
}

export interface RequestOptions {
  method?: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  /** Corps JSON (serialisé automatiquement). */
  body?: unknown;
  /** Corps FormData (multipart — upload d'assets) ; ignorer `body` JSON. */
  formData?: boolean;
  /** En-têtes additionnels (ex. `x-share-token` pour un invité). */
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * Requête API typée. Retourne le corps JSON désérialisé (ou `undefined` pour
 * un 204). Lève `ApiError` sur réponse non 2xx.
 *
 * CSRF : la première mutation d'un client peut obtenir 403 (« Missing csrf
 * secret ») ; le server renvoie alors Set-Cookie + `x-csrf-token` (capturé et
 * mis en cache avant le throw) → on rejoue la requête une fois avec le jeton
 * dérivé frais (convention server REPORT D3, vérifiée par curl).
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
  retried = false,
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  let body: BodyInit | undefined;

  if (options.formData) {
    body = options.body as FormData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  if (method !== 'GET' && method !== 'HEAD') {
    const token = currentCsrfToken();
    if (token) headers['x-csrf-token'] = token;
  }

  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers,
    body,
    signal: options.signal,
    credentials: 'same-origin',
  });

  // Convention tolérée : le server peut renvoyer le jeton CSRF dans l'en-tête.
  const responseToken = response.headers.get('x-csrf-token');
  if (responseToken) rememberCsrfToken(responseToken);

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      // Corps non JSON : on garde le texte brut pour le message d'erreur.
    }
  }

  if (!response.ok) {
    // Retry CSRF unique : 403 sur mutation + jeton frais offert par le server
    // (le cookie `_csrf` est désormais stocké par le navigateur).
    if (!retried && method !== 'GET' && method !== 'HEAD' && response.status === 403 && responseToken) {
      return apiRequest<T>(path, options, true);
    }
    const errorBody = (parsed as ErrorBody | null)?.error;
    throw new ApiError(
      response.status,
      errorBody?.code ?? `http_${response.status}`,
      errorBody?.message ?? (text ? text.slice(0, 300) : response.statusText || `Erreur ${response.status}`),
      errorBody?.details,
    );
  }

  return parsed as T;
}