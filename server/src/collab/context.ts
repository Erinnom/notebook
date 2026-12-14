/**
 * collab/context.ts — contexte d'authentification WS (source de vérité des
 * hooks suivants, protocole WS §3) + erreur d'authentification typée.
 */

/** Rôles effectifs d'une connexion WS. */
export type CollabRole = "owner" | "read" | "write";

/**
 * Contexte authentifié — rempli par `onAuthenticate`, porté par chaque
 * `Connection`. Le client ne peut rien y inférer de plus que ce que l'API
 * lui donne (protocole WS §3).
 */
export interface CollabContext {
  kind: "user" | "guest";
  /** users.id (kind=user uniquement). */
  userId?: string;
  /** shares.id (invité, ou utilisateur passant par un lien). */
  shareId?: string;
  /** Identité affichée (pseudo nettoyé, stampé dans l'awareness). */
  actorPseudo: string;
  documentId: string;
  role: CollabRole;
  /** Expiration du droit d'accès (session ou share) ; lointaine si aucune. */
  expiresAt: Date;
}

/** Codes de fermeture du contrat (protocole WS §3/§5/§6). */
export const CloseCode = {
  Unauthorized: 4401,
  Forbidden: 4403,
  NotFound: 4404,
  Gone: 4410,
  MessageTooLarge: 4411,
  TooManyConnections: 4429,
} as const;

/** Erreur levée par onAuthenticate ; le code devient le code de fermeture. */
export class CollabAuthError extends Error {
  readonly code: number;
  constructor(code: number, reason: string) {
    super(reason);
    this.name = "CollabAuthError";
    this.code = code;
  }
}

/** Période maximale de cache de validité d'un share (protocole WS §5.1). */
export const SHARE_VALIDITY_CACHE_MS = 5_000;

/** Borne par message binaire authentifié (protocole WS §6). */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

/** Borne de connexions simultanées par document (protocole WS §6). */
export const MAX_DOCUMENT_CONNECTIONS = 50;