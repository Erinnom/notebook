/**
 * ids.ts — identifiants, hachages et jetons aléatoires.
 *
 * - Sessions : jeton opaque 256 bits, SHA-256 en base (D4).
 * - Partages : 32 octets → base64url 43 caractères, SHA-256 en base (D5).
 */

import crypto from "node:crypto";

/** SHA-256 d'une chaîne ou d'un buffer → 32 octets. */
export function sha256(input: string | Buffer): Buffer {
  return crypto.createHash("sha256").update(input).digest();
}

/** SHA-256 hex (empreinte `source_hash` des rendus, anti-double-rendu). */
export function sha256Hex(input: string): string {
  return sha256(input).toString("hex");
}

/** UUID v4 (identifiants applicatifs ; `render_jobs.id` == jobId BullMQ). */
export function uuid(): string {
  return crypto.randomUUID();
}

/**
 * Jeton de partage : 32 octets aléatoires encodés base64url (43 caractères,
 * sans padding). Le jeton en clair n'apparaît qu'une fois dans la réponse.
 */
export function shareToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** Jeton de session : 32 octets aléatoires base64url (256 bits). */
export function sessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** SHA-256 d'un jeton (sessions.token_hash, shares.token_hash). */
export function tokenHash(token: string): Buffer {
  return sha256(token);
}

/**
 * Couleur déterministe dérivée d'un identifiant (stamping awareness) :
 * hexadécimal stable, toujours un hexadécimal CSS lisible.
 */
export function colorFromId(id: string): string {
  return `#${sha256Hex(id).slice(0, 6)}`;
}