/**
 * errors.ts — erreur API typée + handlers Fastify (schéma `Error` d'openapi.yaml).
 *
 * Toute réponse d'erreur a la forme :
 *   { "error": { "code": "...", "message": "...", "details"?: ... } }
 */

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown): ApiError =>
  new ApiError(400, "bad_request", message, details);
export const unauthorized = (message = "Authentification requise"): ApiError =>
  new ApiError(401, "unauthorized", message);
export const forbidden = (message = "Droits insuffisants"): ApiError =>
  new ApiError(403, "forbidden", message);
export const notFound = (message = "Introuvable"): ApiError =>
  new ApiError(404, "not_found", message);
export const conflict = (message: string): ApiError =>
  new ApiError(409, "conflict", message);
export const gone = (message = "Lien expiré ou révoqué"): ApiError =>
  new ApiError(410, "gone", message);
export const payloadTooLarge = (message: string): ApiError =>
  new ApiError(413, "payload_too_large", message);
export const unsupportedType = (message: string): ApiError =>
  new ApiError(415, "unsupported_type", message);
export const rateLimited = (message = "Débit dépassé, réessayez plus tard"): ApiError =>
  new ApiError(429, "rate_limited", message);

function codeFromStatus(status: number): string {
  switch (status) {
    case 400: return "bad_request";
    case 401: return "unauthorized";
    case 403: return "forbidden";
    case 404: return "not_found";
    case 405: return "method_not_allowed";
    case 409: return "conflict";
    case 410: return "gone";
    case 413: return "payload_too_large";
    case 415: return "unsupported_type";
    case 429: return "rate_limited";
    default: return status >= 500 ? "internal" : "bad_request";
  }
}

/** Messages courts, sans stacktrace ni chemin absolu, pour les réponses client. */
function clientMessage(error: FastifyError): string {
  if (error.code === "FST_REQ_FILE_TOO_LARGE") return "Fichier trop volumineux (max 5 MiB)";
  if (error.code === "FST_ERR_CTYPE_EMPTY") return "Corps de requête requis";
  if (error.code === "FST_ERR_VALIDATION" || error.validation) return "Requête invalide";
  if (error.statusCode && error.statusCode >= 500) return "Erreur interne";
  return error.message || "Erreur";
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof ApiError) {
      return reply.status(error.status).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, "erreur interne");
    }
    return reply.status(status).send({
      error: { code: codeFromStatus(status), message: clientMessage(error) },
    });
  });

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    if (request.url.startsWith("/api/")) {
      return reply.status(404).send({ error: { code: "not_found", message: "Introuvable" } });
    }
    return reply.status(404).send({ error: { code: "not_found", message: "Introuvable" } });
  });
}