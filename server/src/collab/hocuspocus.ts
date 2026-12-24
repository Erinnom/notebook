/**
 * collab/hocuspocus.ts — instance Hocuspocus + câblage crossws sur le
 * `http.Server` partagé (décision D2, protocole WS §1).
 *
 * - Authentification exclusive cookie (utilisateur) / jeton (invité) dans
 *   `onAuthenticate` (protocole WS §3) ; codes de fermeture du contrat.
 * - Lecture seule imposée par le server (`connectionConfig.readOnly`).
 * - Estampage awareness `pseudo`/`color` depuis le contexte (§2).
 * - Révocation à chaud : cache 5 s dans `beforeHandleMessage` (§5.1) +
 *   pub/sub Redis `share:revoked:<shareId>` (§5.2) + revalidation `onTokenSync` (§5.3).
 * - Persistance PostgreSQL via hooks de premier niveau (`onLoadDocument` /
 *   `onStoreDocument` — l'extension `@hocuspocus/extension-database` décode en
 *   V1 et est écartée, server/REPORT-phase2.md D6) : `yjs_state` source de
 *   vérité, `content_md` dérivé (même transaction).
 */

import type { IncomingMessage } from "node:http";
import type { Server as HttpServer } from "node:http";
import { Hocuspocus, type Connection } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import type { Message, Peer } from "crossws";
import { Redis } from "ioredis";
import type { Pool } from "pg";
import * as Y from "yjs";
import type { Config } from "../config.js";
import { allowedOrigins } from "../config.js";
import { authenticateFromToken } from "../auth/sessions.js";
import { tokenHash, colorFromId } from "../lib/ids.js";
import { sanitizePseudo } from "../lib/sanitize.js";
import { getDocument, storeDocumentState } from "../db/queries/documents.js";
import { resolveProjectRole } from "../db/queries/members.js";
import {
  findActiveShareForDocument,
  findShareByTokenHash,
  shareValidity,
  type ShareWithContext,
} from "../db/queries/shares.js";
import { findActiveSession } from "../db/queries/sessions.js";
import { YTEXT_KEY } from "../routes/documents.js";
import {
  CloseCode,
  CollabAuthError,
  MAX_DOCUMENT_CONNECTIONS,
  MAX_MESSAGE_BYTES,
  SHARE_VALIDITY_CACHE_MS,
  type CollabContext,
} from "./context.js";

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const REVOCATION_CHANNEL_PREFIX = "share:revoked:";
const FAR_FUTURE = new Date("9999-12-31T00:00:00Z");

export interface CollabDeps {
  config: Config;
  pool: Pool;
  redisUrl: string;
}

export interface CollabRuntime {
  hocuspocus: Hocuspocus<CollabContext>;
  /** Monte l'`upgrade` HTTP (contrôle d'origine + path `/collab`). */
  attachUpgrade(httpServer: HttpServer): void;
  /** Coupe les connexions d'un share révoqué (aussi appelé par le pub/sub). */
  closeShareConnections(shareId: string): void;
  /** Arrêt propre : abonné Redis, connexions, flush de persistance. */
  stop(): Promise<void>;
}

/** Cookie `nb_session` brut (en-tête Cookie de l'upgrade). */
function readSessionCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === "nb_session") {
      const value = part.slice(idx + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

/** Validité d'un share, cachée au plus SHARE_VALIDITY_CACHE_MS (protocole §5.1). */
function createShareValidityCache(pool: Pool) {
  const cache = new Map<string, { valid: boolean; checkedAt: number }>();
  return async (shareId: string): Promise<boolean> => {
    const now = Date.now();
    const hit = cache.get(shareId);
    if (hit && now - hit.checkedAt < SHARE_VALIDITY_CACHE_MS) return hit.valid;
    const { revoked, expired } = await shareValidity(pool, shareId);
    const valid = !revoked && !expired;
    cache.set(shareId, { valid, checkedAt: now });
    return valid;
  };
}

export function createCollab(deps: CollabDeps): CollabRuntime {
  const { config, pool } = deps;

  /* ------------------------------------------------ registres en mémoire */
  const peerByRequest = new WeakMap<object, Peer>();
  const shareConnections = new Map<string, Set<Connection<CollabContext>>>();
  const shareValid = createShareValidityCache(pool);

  const closeShareConnections = (shareId: string): void => {
    const connections = shareConnections.get(shareId);
    if (!connections) return;
    for (const connection of connections) {
      try {
        connection.webSocket.close(CloseCode.Gone, "share revoked");
      } catch {
        // socket déjà morte : sans impact.
      }
    }
    shareConnections.delete(shareId);
  };

  /* ------------------------------------------------------ authentification */
  async function authenticate(payload: {
    token: string;
    documentName: string;
    requestHeaders: Headers;
    requestParameters: URLSearchParams;
    connectionConfig: { readOnly: boolean; isAuthenticated: boolean };
  }): Promise<Partial<CollabContext>> {
    const document = await getDocument(pool, payload.documentName);
    if (!document) {
      throw new CollabAuthError(CloseCode.NotFound, "document not found");
    }

    /* --- invité : jeton de partage dans le message d'authentification --- */
    if (payload.token.length > 0) {
      if (!SHARE_TOKEN_RE.test(payload.token)) {
        throw new CollabAuthError(CloseCode.Unauthorized, "invalid share token");
      }
      const share = await findShareByTokenHash(pool, tokenHash(payload.token));
      // Contrat §3 : absent / révoqué / expiré → 4401.
      if (!share) {
        throw new CollabAuthError(CloseCode.Unauthorized, "share not found");
      }
      if (share.revoked_at !== null) {
        throw new CollabAuthError(CloseCode.Unauthorized, "share revoked");
      }
      if (share.expires_at !== null && share.expires_at.getTime() <= Date.now()) {
        throw new CollabAuthError(CloseCode.Unauthorized, "share expired");
      }
      // D17 : le partage porte sur le PROJET — tout document du projet est
      // accessible ; un document HORS projet → 4403.
      if (!document.project_id || document.project_id !== share.project_id) {
        throw new CollabAuthError(CloseCode.Forbidden, "document outside the shared project");
      }
      payload.connectionConfig.readOnly = share.role === "read";
      const rawPseudo = payload.requestParameters.get("pseudo") ?? "";
      const pseudo = sanitizePseudo(rawPseudo) || "Invité";
      return {
        kind: "guest",
        shareId: share.id,
        actorPseudo: pseudo,
        documentId: payload.documentName,
        role: share.role,
        expiresAt: share.expires_at ?? FAR_FUTURE,
      };
    }

    /* --- utilisateur : cookie de session transmis à l'upgrade --- */
    const sessionToken = readSessionCookie(payload.requestHeaders.get("cookie"));
    if (!sessionToken) {
      throw new CollabAuthError(CloseCode.Unauthorized, "no session cookie");
    }
    const session = await findActiveSession(pool, tokenHash(sessionToken));
    if (!session) {
      throw new CollabAuthError(CloseCode.Unauthorized, "session invalid or expired");
    }

    if (document.owner_id === session.user_id) {
      payload.connectionConfig.readOnly = false;
      return {
        kind: "user",
        userId: session.user_id,
        actorPseudo: session.pseudo,
        documentId: payload.documentName,
        role: "owner",
        expiresAt: session.expires_at,
      };
    }

    // D26/D28 (bug 2026-12-24) : rôle EFFECTIF sur le projet du document —
    // le PROPRIÉTAIRE du projet (jamais « membre » de son propre projet, D26)
    // y accédait en 4403 sur un document créé par un membre, alors que REST
    // accorde déjà `myRole: owner`. `resolveProjectRole` couvre owner implicite
    // + adhésion (manage ≡ write pour la collaboration).
    if (document.project_id) {
      const projectRole = await resolveProjectRole(pool, session.user_id, document.project_id);
      if (projectRole) {
        payload.connectionConfig.readOnly = projectRole === "read";
        return {
          kind: "user",
          userId: session.user_id,
          actorPseudo: session.pseudo,
          documentId: payload.documentName,
          role:
            projectRole === "owner" ? "owner" : projectRole === "read" ? "read" : "write",
          expiresAt: session.expires_at,
        };
      }
    }

    // Utilisateur sans adhésion : partage actif portant sur le PROJET du
    // document (décision D17).
    const share = await findActiveShareForDocument(pool, payload.documentName);
    if (!share) {
      throw new CollabAuthError(CloseCode.Forbidden, "no access to this document");
    }
    payload.connectionConfig.readOnly = share.role === "read";
    return {
      kind: "user",
      userId: session.user_id,
      shareId: share.id,
      actorPseudo: session.pseudo,
      documentId: payload.documentName,
      role: share.role,
      expiresAt: share.expires_at ?? session.expires_at,
    };
  }

  /** Fermeture codée d'une échec d'authentification (le hook n'a pas la socket). */
  function failAuth(payload: { request: unknown }, error: CollabAuthError): void {
    const peer = peerByRequest.get(payload.request as object);
    if (!peer) return;
    // La réponse « permission-denied » d'Hocuspocus part avant le frame de
    // fermeture (macrotache), le client voit le code du contrat.
    setTimeout(() => {
      try {
        peer.close(error.code, error.message);
      } catch {
        // déjà fermée.
      }
    }, 0);
  }

  /* ---------------------------------------------------------- persistance */
  /**
   * Charge `yjs_state` (contrat : `Y.encodeStateAsUpdateV2`) dans un Y.Doc.
   * `applyUpdateV2` (décodeur V2) est impératif : l'extension standard
   * `@hocuspocus/extension-database` décode via `applyUpdate` (V1) et vide
   * silencieusement un état encodé en V2 — d'où des hooks dédiés ici.
   */
  async function loadDocumentState(documentName: string, document: Y.Doc): Promise<void> {
    const { rows } = await pool.query<{ yjs_state: Buffer | null }>(
      "SELECT yjs_state FROM documents WHERE id = $1",
      [documentName],
    );
    const state = rows[0]?.yjs_state;
    if (state && state.length > 0) {
      Y.applyUpdateV2(document, new Uint8Array(state));
    }
  }

  /* ------------------------------------------------------------ Hocuspocus */
  const hocuspocus = new Hocuspocus<CollabContext>({
    // Protocole WS §6 — bornes imposées par le contrat.
    timeout: 30_000,
    maxUnauthenticatedQueueSize: 2 * 1024 * 1024,
    maxUnauthenticatedQueueMessages: 500,
    maxPendingDocuments: 4,
    // §7 — debounce de persistance (valeurs du contrat, posées explicitement).
    debounce: 2_000,
    maxDebounce: 10_000,

    // §7 — persistance : `yjs_state` (V2) source de vérité, `content_md` dérivé.
    onLoadDocument: async ({ documentName, document }) => {
      await loadDocumentState(documentName, document as unknown as Y.Doc);
    },
    onStoreDocument: async ({ documentName, document }) => {
      const ydoc = document as unknown as Y.Doc;
      // `getText` (≠ `get`) : `get(name)` renvoie un AbstractType nu ; `getText`
      // upgrade vers le vrai Y.Text (contenu lisible).
      const text = ydoc.getText(YTEXT_KEY);
      const contentMd = text instanceof Y.Text ? text.toString() : "";
      await storeDocumentState(pool, {
        documentId: documentName,
        yjsState: Buffer.from(Y.encodeStateAsUpdateV2(ydoc)),
        contentMd,
      });
    },

    onAuthenticate: async (payload) => {
      try {
        return await authenticate(payload);
      } catch (error) {
        if (error instanceof CollabAuthError) failAuth(payload, error);
        throw error;
      }
    },

    onTokenSync: async ({ token, connection }) => {
      // §5.3 — revalidation à chaud (changement de rôle d'un share, cas limite).
      if (!token || !SHARE_TOKEN_RE.test(token)) return;
      const share = await findShareByTokenHash(pool, tokenHash(token));
      const context = connection.context;
      if (!share || share.revoked_at !== null) {
        connection.webSocket.close(CloseCode.Gone, "share revoked");
        return;
      }
      if (share.expires_at !== null && share.expires_at.getTime() <= Date.now()) {
        connection.webSocket.close(CloseCode.Gone, "share expired");
        return;
      }
      connection.readOnly = share.role === "read";
      if (context && context.kind === "guest") {
        context.role = share.role;
        context.expiresAt = share.expires_at ?? FAR_FUTURE;
      }
    },

    connected: async ({ connection, context }) => {
      // §6 — au-delà de 50 connexions simultanées : rejet 4429.
      if (connection.document.getConnectionsCount() > MAX_DOCUMENT_CONNECTIONS) {
        try {
          connection.webSocket.close(CloseCode.TooManyConnections, "too many connections");
        } catch {
          // sans impact.
        }
        return;
      }
      // Registre pour la révocation à chaud (§5.2).
      const shareId = context?.shareId;
      if (shareId) {
        let set = shareConnections.get(shareId);
        if (!set) {
          set = new Set();
          shareConnections.set(shareId, set);
        }
        set.add(connection);
        connection.onClose(() => {
          set.delete(connection);
          if (set.size === 0) shareConnections.delete(shareId);
        });
      }
    },

    beforeHandleMessage: async ({ context, connection, update }) => {
      // §6 — message binaire > 1 MiB : fermeture 4411.
      if (update.byteLength > MAX_MESSAGE_BYTES) {
        try {
          connection.webSocket.close(CloseCode.MessageTooLarge, "message too large");
        } catch {
          // sans impact.
        }
        throw { code: CloseCode.MessageTooLarge, reason: "message too large" };
      }
      // §5.1 — partages : relecture (cache ≤ 5 s) ; expiré/révoqué → 4410.
      const shareId = context?.shareId;
      if (shareId && !(await shareValid(shareId))) {
        try {
          connection.webSocket.close(CloseCode.Gone, "share revoked or expired");
        } catch {
          // sans impact.
        }
        throw { code: CloseCode.Gone, reason: "share revoked or expired" };
      }
    },

    beforeHandleAwareness: async ({ states, context, socketId }) => {
      // §2 — estampage : le server écrase pseudo/color ; selection/focus
      // (choix client) sont préservés. Un client ne peut pas usurper l'identité.
      if (!context) return;
      const identitySeed =
        context.kind === "user" ? (context.userId ?? context.documentId) : `${context.shareId ?? "guest"}:${socketId}`;
      const color = colorFromId(identitySeed);
      for (const state of states.values()) {
        const existing = (state.user ?? {}) as Record<string, unknown>;
        state.user = { ...existing, pseudo: context.actorPseudo, color };
      }
    },
  });

  /* ------------------------------------------------------------- crossws */
  const wsServer = crossws({
    // F10 (audit phase 4) : sans cette option, `ws` tamponne chaque frame
    // jusqu'à ~100 Mio par défaut — la vérification Hocuspocus « message
    // > 1 Mio → 4411 » (ci-dessous) n'arrive qu'après. `maxPayload` 2 Mio
    // (1 Mio de contrat + marge) borne le tampon avant assemblage.
    serverOptions: { maxPayload: 2 * 1024 * 1024 },
    hooks: {
      open: (peer: Peer) => {
        peerByRequest.set(peer.request, peer);
        // `peer.websocket` est un proxy `Partial<WebSocket>` : le cast vers
        // l'argument attendu par handleConnection (WebSocket | WebSocketLike)
        // est le câblage de référence de Hocuspocus (Server class).
        const websocket = peer.websocket as Parameters<
          Hocuspocus<CollabContext>["handleConnection"]
        >[0];
        const clientConnection = hocuspocus.handleConnection(websocket, peer.request);
        (peer as Peer & { _hocuspocus?: ReturnType<Hocuspocus<CollabContext>["handleConnection"]> })._hocuspocus =
          clientConnection;
        (peer.websocket as { on?(event: string, cb: () => void): void }).on?.("pong", () => {
          clientConnection.touch();
        });
      },
      message: (peer: Peer, message: Message) => {
        const client = (peer as Peer & { _hocuspocus?: { handleMessage(data: Uint8Array): void } })._hocuspocus;
        client?.handleMessage(message.uint8Array());
      },
      close: (peer: Peer, event: { code?: number; reason?: string }) => {
        const client = (peer as Peer & {
          _hocuspocus?: { handleClose(event: { code?: number; reason?: string }): void };
        })._hocuspocus;
        client?.handleClose({ code: event.code, reason: event.reason });
      },
      error: (peer: Peer, error: unknown) => {
        // Les erreurs de socket sont courantes (client parti) : journalisées, pas fatales.
        void peer;
        void error;
      },
    },
  });

  const attachUpgrade = (httpServer: HttpServer): void => {
    const origins = allowedOrigins(config);
    httpServer.on("upgrade", (request: IncomingMessage, socket, head: Buffer) => {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      if (url.pathname !== "/collab") {
        socket.destroy();
        return;
      }
      // Origine : acceptée si absente (clients non-navigateurs : provider node,
      // tests) ou si présente dans la liste autorisée. Repli : origine atteinte
      // derrière le proxy inverse — Caddy, seul entrant, pose et écrase
      // X-Forwarded-Proto et transmet le Host tel quel, ce qui permet de
      // reconnaître l'origine réelle (scheme://host) et de couvrir un site
      // servi sur une autre origine que PUBLIC_URL (ex. HTTPS sur un port
      // distinct) sans configuration supplémentaire. Anti-CSWSH préservé :
      // une page venue d'un autre site présente une origine qui ne correspond
      // pas à l'origine atteinte. Refus : 401 avant upgrade.
      const origin = request.headers.origin;
      if (origin) {
        const proto = request.headers["x-forwarded-proto"];
        const host = request.headers.host;
        const reached =
          typeof proto === "string" && proto.length > 0 && host ? `${proto}://${host}` : null;
        if (!origins.includes(origin) && reached !== origin) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
      }
      void wsServer.handleUpgrade(request, socket, head);
    });
  };

  /* ------------------------------------------- révocation à chaud (Redis) */
  const subscriber = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  let stopped = false;

  void (async () => {
    await subscriber.psubscribe(`${REVOCATION_CHANNEL_PREFIX}*`);
    subscriber.on("pmessage", (_pattern: string, channel: string) => {
      const shareId = channel.slice(REVOCATION_CHANNEL_PREFIX.length);
      if (shareId) closeShareConnections(shareId);
    });
  })();

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try {
      hocuspocus.closeConnections();
      hocuspocus.flushPendingStores();
    } catch {
      // sans impact.
    }
    try {
      subscriber.disconnect();
    } catch {
      // sans impact.
    }
  };

  return { hocuspocus, attachUpgrade, closeShareConnections, stop };
}

/** Export bas niveau pour les tests (résolution d'un share avec contexte doc). */
export type { ShareWithContext };