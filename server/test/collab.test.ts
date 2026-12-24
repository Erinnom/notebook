/**
 * test/collab.test.ts — WebSocket /collab (contracts/websocket-protocol.md) :
 * authentification cookie/jeton (onAuthenticate), convergence temps réel,
 * readOnly invité, codes de fermeture du contrat (4401/4403/4404/4410/4411),
 * estampage awareness, révocation à chaud (pub/sub Redis), persistance
 * yjs_state + content_md et rechargement à la reconnexion.
 *
 * Serveur réel : Fastify + crossws + Hocuspocus sur un port éphémère.
 */

import { HocuspocusProvider } from "@hocuspocus/provider";
import { randomBytes } from "node:crypto";
import net, { type AddressInfo } from "node:net";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { WebSocket } from "ws";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCollab, type CollabRuntime } from "../src/collab/hocuspocus.js";
import {
  apiCall,
  registerSession,
  startTestEnv,
  stopTestEnv,
  truncateAll,
  until,
  type Session,
  type TestEnv,
} from "./helpers.js";

/* ------------------------------------------------------------ protocole bas niveau */

/** Message d'authentification client : varString(docName) + Auth(Token) + varString(token). */
function authFrame(documentName: string, token: string): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarString(enc, documentName);
  encoding.writeVarUint(enc, 2); // MessageType.Auth
  encoding.writeVarUint(enc, 0); // AuthMessageType.Token
  encoding.writeVarString(enc, token);
  return encoding.toUint8Array(enc);
}

interface ServerFrame {
  type: number;
  authType?: number;
  text?: string;
}

function decodeFrame(data: Uint8Array): ServerFrame | null {
  try {
    const dec = decoding.createDecoder(data);
    decoding.readVarString(dec); // adresse (documentName[\\0sessionId])
    const type = decoding.readVarUint(dec);
    if (type === 2) {
      const authType = decoding.readVarUint(dec);
      let text: string | undefined;
      try {
        text = decoding.readVarString(dec);
      } catch {
        // pas de charge utile (ex. demande de token).
      }
      return { type, authType, text };
    }
    return { type };
  } catch {
    return null;
  }
}

function rawConnect(path: string, cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, cookie ? { headers: { Cookie: cookie } } : undefined);
    ws.on("open", () => resolve(ws));
    ws.on("error", reject);
    ws.on("unexpected-response", (_req, res) => reject(new Error(`upgrade refusé : ${res.statusCode}`)));
  });
}

/**
 * Envoi manuel d'une requête d'upgrade WebSocket (sockets bruts) : retourne le
 * code de la réponse HTTP sans effectuer le handshake complet. Permet de
 * tester le contrôle d'origine du server à l'upgrade.
 */
function upgradeStatus(path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const hasHost = Object.keys(headers).some((k) => k.toLowerCase() === "host");
    const lines = [
      `GET ${path} HTTP/1.1`,
      ...(hasHost ? [] : [`Host: 127.0.0.1:${port}`]),
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
      "",
      "",
    ];
    const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
      sock.write(lines.join("\r\n"));
    });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("upgrade : délai dépassé"));
    }, 8_000);
    let head = "";
    sock.on("data", (d) => {
      head += d.toString("latin1");
      const m = /^HTTP\/1\.1 (\d{3})/.exec(head);
      if (m) {
        clearTimeout(timer);
        sock.destroy();
        resolve(Number(m[1]));
      }
    });
    sock.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/** Attend le premier frame d'authentification du server. */
function waitAuth(ws: WebSocket, timeoutMs = 8_000): Promise<ServerFrame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("authentification : délai dépassé")), timeoutMs);
    const onMessage = (data: Buffer): void => {
      const frame = decodeFrame(new Uint8Array(data));
      if (frame && frame.type === 2) {
        clearTimeout(timer);
        resolve(frame);
      }
    };
    ws.on("message", onMessage);
    ws.on("close", (code: number) => {
      clearTimeout(timer);
      reject(new Error(`fermé avant authentification (code ${code})`));
    });
    ws.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitClose(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.on("close", (code: number) => resolve(code)));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------ fixture */

let env: TestEnv;
let app: TestEnv["app"];
let pool: TestEnv["pool"];
let collab: CollabRuntime;
let port: number;
let alice: Session;
let bob: Session;

async function createDoc(title: string, markdown = ""): Promise<string> {
  const res = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title, markdown } });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

/** Crée un partage PORTÉ PAR LE PROJET du document (décision D17). */
async function createShare(docId: string, role: "read" | "write"): Promise<{ token: string; id: string }> {
  const doc = await apiCall(app, "GET", `/api/documents/${docId}`, { session: alice });
  expect(doc.statusCode).toBe(200);
  const res = await apiCall(app, "POST", `/api/projects/${doc.json().projectId}/shares`, { session: alice, body: { role } });
  expect(res.statusCode).toBe(201);
  return { token: res.json().token as string, id: res.json().id as string };
}

/** Le projet porteur du document (décision D17). */
async function projectOf(docId: string): Promise<string> {
  const res = await apiCall(app, "GET", `/api/documents/${docId}`, { session: alice });
  expect(res.statusCode).toBe(200);
  return res.json().projectId as string;
}

/**
 * Document dans un projet FRAIS : aucun partage hérité d'un test précédent
 * (les partages portent désormais le PROJET — D17 — et la base n'est pas
 * tronquée entre les tests d'un même fichier).
 */
async function createIsolatedDoc(title: string): Promise<{ projectId: string; docId: string }> {
  const project = await apiCall(app, "POST", "/api/projects", { session: alice, body: { name: title } });
  expect(project.statusCode).toBe(201);
  const projectId = project.json().id as string;
  const res = await apiCall(app, "POST", "/api/documents", {
    session: alice,
    body: { title, projectId },
  });
  expect(res.statusCode).toBe(201);
  return { projectId, docId: res.json().id as string };
}

/** Fournier utilisateur : cookie de session à l'upgrade (aucun message d'auth nécessaire). */
function connectUser(cookie: string, documentId: string) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  class CookieSocket extends WebSocket {
    constructor(address: string | URL) {
      super(String(address), { headers: { Cookie: cookie } });
    }
  }
  // `WebSocketPolyfill` est accepté à l'exécution par le fournisseur de WS
  // sous-jacent mais absent du type public du provider — d'où le cast.
  const options = {
    url: `ws://127.0.0.1:${port}/collab`,
    name: documentId,
    document: ydoc,
    awareness,
    WebSocketPolyfill: CookieSocket,
  };
  const provider = new HocuspocusProvider(
    options as ConstructorParameters<typeof HocuspocusProvider>[0],
  );
  return { provider, ydoc, awareness };
}

/** Fournier invité : jeton dans le message d'auth + query params (pseudo). */
function connectGuest(token: string, documentId: string, pseudo?: string) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const query = `?token=${encodeURIComponent(token)}${pseudo ? `&pseudo=${encodeURIComponent(pseudo)}` : ""}`;
  const provider = new HocuspocusProvider({
    url: `ws://127.0.0.1:${port}/collab${query}`,
    name: documentId,
    token,
    document: ydoc,
    awareness,
  });
  return { provider, ydoc, awareness };
}

const synced = (p: { provider: HocuspocusProvider }): Promise<void> =>
  until(
    () => p.provider.isSynced && p.provider.isAuthenticated,
    Boolean,
    10_000,
  ).then(() => undefined);

describe("collaboration WS /collab", () => {
  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
    pool = env.pool;
    collab = createCollab({ config: env.config, pool: env.pool, redisUrl: env.config.REDIS_URL });
    collab.attachUpgrade(app.server);
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as AddressInfo).port;
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
    bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
  });

  afterAll(async () => {
    await collab.stop();
    await env.stop();
  });

  it("utilisateur authentifié par cookie : convergence A→B puis B→A", async () => {
    const docId = await createDoc("Convergence", "# Départ\n");
    const a = connectUser(alice.cookie, docId);
    const b = connectUser(alice.cookie, docId);
    await synced(a);
    await synced(b);

    // A édite → B reçoit.
    const textA = a.ydoc.getText("default");
    textA.insert(textA.length, " — EDIT A");
    await until(() => b.ydoc.getText("default").toString().includes("EDIT A"), Boolean, 10_000);

    // B édite → A reçoit.
    b.ydoc.getText("default").insert(0, "EDIT B\n");
    await until(() => a.ydoc.getText("default").toString().startsWith("EDIT B"), Boolean, 10_000);

    a.provider.destroy();
    b.provider.destroy();
  });

  it("scope annoncé à l'authentification : read-write (owner) / readonly (invité read)", async () => {
    const docId = await createDoc("Scopes");
    const readShare = await createShare(docId, "read");

    const ownerWs = await rawConnect("/collab", alice.cookie);
    ownerWs.send(authFrame(docId, ""));
    const ownerFrame = await waitAuth(ownerWs);
    expect(ownerFrame.authType).toBe(2); // Authenticated
    expect(ownerFrame.text).toBe("read-write");
    ownerWs.close();

    const guestWs = await rawConnect(`/collab?token=${readShare.token}`);
    guestWs.send(authFrame(docId, readShare.token));
    const guestFrame = await waitAuth(guestWs);
    expect(guestFrame.authType).toBe(2);
    expect(guestFrame.text).toBe("readonly");
    guestWs.close();
  });

  it("D26 : membre du projet — scope selon le rôle ; sans adhésion → 4403", async () => {
    const iso = await createIsolatedDoc("Projet membre D26");
    const carol = await registerSession(app, "carol@test.local", "carol-password-1", "Carol");

    // Sans adhésion (et sans partage) : 4403.
    const stranger = await rawConnect("/collab", carol.cookie);
    stranger.send(authFrame(iso.docId, ""));
    await waitAuth(stranger);
    expect(await waitClose(stranger)).toBe(4403);

    // Membre « read » : authentifié, scope readonly.
    const addRead = await apiCall(app, "POST", `/api/projects/${iso.projectId}/members`, {
      session: alice,
      body: { email: "carol@test.local", role: "read" },
    });
    expect(addRead.statusCode).toBe(201);
    const readWs = await rawConnect("/collab", carol.cookie);
    readWs.send(authFrame(iso.docId, ""));
    const readFrame = await waitAuth(readWs);
    expect(readFrame.authType).toBe(2);
    expect(readFrame.text).toBe("readonly");
    readWs.close();

    // Promotion « write » : scope read-write.
    const promote = await apiCall(app, "PATCH", `/api/projects/${iso.projectId}/members/${carol.userId}`, {
      session: alice,
      body: { role: "write" },
    });
    expect(promote.statusCode).toBe(200);
    const writeWs = await rawConnect("/collab", carol.cookie);
    writeWs.send(authFrame(iso.docId, ""));
    const writeFrame = await waitAuth(writeWs);
    expect(writeFrame.authType).toBe(2);
    expect(writeFrame.text).toBe("read-write");
    writeWs.close();
  });

  it("bug 2026-12-24 : le PROPRIÉTAIRE du projet ouvre un document créé par un membre (read-write)", async () => {
    // Le propriétaire n'est JAMAIS un membre (D26) : `findMembership` ne le
    // couvrait pas → 4403 sur la connexion collab d'un document créé par un
    // membre, alors que REST accorde déjà `myRole: owner` (D28). La connexion
    // WS doit passer par le rôle EFFECTIF du projet (resolveProjectRole).
    const iso = await createIsolatedDoc("Projet membre D26 bis");
    const bobSession = await registerSession(app, "bob2@test.local", "bob2-password-12", "BobDeux");
    const add = await apiCall(app, "POST", `/api/projects/${iso.projectId}/members`, {
      session: alice,
      body: { email: "bob2@test.local", role: "write" },
    });
    expect(add.statusCode).toBe(201);

    // Bob (membre write) crée un document DANS le projet d'Alice.
    const created = await apiCall(app, "POST", "/api/documents", {
      session: bobSession,
      body: { title: "Doc de Bob", projectId: iso.projectId },
    });
    expect(created.statusCode).toBe(201);
    const memberDocId = created.json().id as string;

    // Alice (propriétaire du projet, PAS du document) : authentifiée, read-write.
    const ownerWs = await rawConnect("/collab", alice.cookie);
    ownerWs.send(authFrame(memberDocId, ""));
    const ownerFrame = await waitAuth(ownerWs);
    expect(ownerFrame.authType).toBe(2);
    expect(ownerFrame.text).toBe("read-write");
    ownerWs.close();

    // Et la convergence temps réel fonctionne dans les deux sens.
    const aliceConn = connectUser(alice.cookie, memberDocId);
    const bobConn = connectUser(bobSession.cookie, memberDocId);
    await synced(aliceConn);
    await synced(bobConn);
    aliceConn.ydoc.getText("default").insert(0, "EDIT OWNER\n");
    await until(() => bobConn.ydoc.getText("default").toString().startsWith("EDIT OWNER"), Boolean, 10_000);
    aliceConn.provider.destroy();
    bobConn.provider.destroy();
  });

  it("D17 : le même jeton ouvre un AUTRE document du projet ; hors projet → 4403", async () => {
    const iso = await createIsolatedDoc("Projet D17");
    const share = await createShare(iso.docId, "read");

    // Un SECOND document créé ensuite dans le même projet : accessible avec
    // le MÊME jeton (le partage porte le projet, pas le document).
    const second = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc ultérieur", projectId: iso.projectId },
    });
    expect(second.statusCode).toBe(201);
    const secondDocId = second.json().id as string;

    const guest = await rawConnect(`/collab?token=${share.token}`);
    guest.send(authFrame(secondDocId, share.token));
    const frame = await waitAuth(guest);
    expect(frame.authType).toBe(2);
    guest.close();

    // Document HORS projet partagé → 4403 (Forbidden).
    const outside = await createDoc("Hors projet");
    const guest2 = await rawConnect(`/collab?token=${share.token}`);
    guest2.send(authFrame(outside, share.token));
    await waitAuth(guest2);
    expect(await waitClose(guest2)).toBe(4403);
  });

  it("invité read-only : le server rejette ses mises à jour", async () => {
    const docId = await createDoc("ReadOnly", "Contenu initial\n");
    const share = await createShare(docId, "read");

    const owner = connectUser(alice.cookie, docId);
    await synced(owner);
    const guest = connectGuest(share.token, docId, "Invité");
    await synced(guest);

    // Le client invité applique localement, mais le server (readOnly) refuse.
    guest.ydoc.getText("default").insert(guest.ydoc.getText("default").length, " GUEST-XYZ");
    await sleep(1_200);
    expect(owner.ydoc.getText("default").toString()).toBe("Contenu initial\n");
    // Et rien n'est persisté côté server.
    const { rows } = await pool.query<{ content_md: string | null }>(
      "SELECT content_md FROM documents WHERE id = $1",
      [docId],
    );
    expect(rows[0]?.content_md).not.toContain("GUEST-XYZ");

    owner.provider.destroy();
    guest.provider.destroy();
  });

  it("échecs d'authentification : jeton inconnu 4401, sans session 4401, sans droit 4403, doc inconnu 4404", async () => {
    const docId = await createDoc("AuthEchecs");

    // Jeton de format valide mais inconnu → 4401.
    const unknownToken = "A".repeat(43);
    const ws1 = await rawConnect(`/collab?token=${unknownToken}`);
    ws1.send(authFrame(docId, unknownToken));
    const frame1 = await waitAuth(ws1);
    expect(frame1.authType).toBe(1); // PermissionDenied
    expect(await waitClose(ws1)).toBe(4401);

    // Aucun cookie, jeton vide → 4401.
    const ws2 = await rawConnect("/collab");
    ws2.send(authFrame(docId, ""));
    await waitAuth(ws2);
    expect(await waitClose(ws2)).toBe(4401);

    // Utilisateur connecté sans droit sur le doc → 4403. Document dans un
    // projet FRAIS : aucun partage actif ne peut le couvrir (D17 : un
    // partage porte tout le projet, donc un partage hérité donnerait accès).
    const isolated = await createIsolatedDoc("IsoAuthEchecs");
    const ws3 = await rawConnect("/collab", bob.cookie);
    ws3.send(authFrame(isolated.docId, ""));
    const frame3 = await waitAuth(ws3);
    expect(frame3.authType).toBe(1);
    expect(await waitClose(ws3)).toBe(4403);

    // Document inconnu → 4404.
    const ws4 = await rawConnect("/collab", alice.cookie);
    ws4.send(authFrame("11111111-2222-3333-4444-555555555555", ""));
    await waitAuth(ws4);
    expect(await waitClose(ws4)).toBe(4404);
  });

  it("contrôle d'origine à l'upgrade : allowlist, origine atteinte derrière le proxy, refus", async () => {
    const docId = await createDoc("Origine");
    const path = `/collab?document=${docId}`;

    // Origine explicitement autorisée (PUBLIC_URL de l'env de test).
    expect(await upgradeStatus(path, { Origin: "http://localhost:3000" })).toBe(101);

    // Origine inconnue et sans indication de proxy → refusée.
    expect(await upgradeStatus(path, { Origin: "https://evil.example" })).toBe(401);

    // Origine hors liste mais atteinte derrière le proxy inverse (Caddy écrase
    // X-Forwarded-Proto ; le Host est transmis tel quel) → acceptée.
    expect(
      await upgradeStatus(path, {
        Origin: "https://localhost:18443",
        Host: "localhost:18443",
        "X-Forwarded-Proto": "https",
      }),
    ).toBe(101);

    // Origine incohérente avec X-Forwarded-Proto → refusée (CSWSH).
    expect(
      await upgradeStatus(path, {
        Origin: "https://localhost:18443",
        Host: "localhost:18443",
        "X-Forwarded-Proto": "http",
      }),
    ).toBe(401);
  });

  it("révocation à chaud : la connexion invité est coupée en 4410", async () => {
    const docId = await createDoc("Révocation");
    const share = await createShare(docId, "write");

    const ws = await rawConnect(`/collab?token=${share.token}`);
    ws.send(authFrame(docId, share.token));
    const frame = await waitAuth(ws);
    expect(frame.authType).toBe(2); // authentifié d'abord

    const closed = waitClose(ws);
    const revoke = await apiCall(app, "DELETE", `/api/projects/${await projectOf(docId)}/shares/${share.id}`, {
      session: alice,
    });
    expect(revoke.statusCode).toBe(204);
    // Pub/sub Redis → fermeture immédiate avec le code du contrat.
    expect(await closed).toBe(4410);
  });

  it("message binaire > 1 MiB → fermeture 4411", async () => {
    const docId = await createDoc("GrosMessage");
    const ws = await rawConnect("/collab", alice.cookie);
    ws.send(authFrame(docId, ""));
    const frame = await waitAuth(ws);
    expect(frame.authType).toBe(2);

    const enc = encoding.createEncoder();
    encoding.writeVarString(enc, docId);
    encoding.writeVarUint(enc, 0); // Sync
    const big = Buffer.concat([encoding.toUint8Array(enc), Buffer.alloc(1024 * 1024 + 256)]);

    const closed = waitClose(ws);
    ws.send(big);
    expect(await closed).toBe(4411);
  });

  it("awareness : le server estampe pseudo/color ; le client ne peut pas usurper", async () => {
    const docId = await createDoc("Awareness");
    const share = await createShare(docId, "write");

    const owner = connectUser(alice.cookie, docId);
    await synced(owner);
    const guest = connectGuest(share.token, docId, "Zorro");
    await synced(guest);

    // Le client invité prétend autre chose ; le server écrase (pseudo du lien + color dérivée).
    guest.awareness.setLocalStateField("user", { pseudo: "Usurpateur", color: "#ff0000" });

    await until(
      () => {
        for (const state of owner.awareness.getStates().values()) {
          const user = (state as { user?: { pseudo?: string } }).user;
          if (user?.pseudo === "Zorro") return true;
        }
        return false;
      },
      Boolean,
      10_000,
    );

    for (const state of owner.awareness.getStates().values()) {
      const user = (state as { user?: { pseudo?: string; color?: string } }).user;
      expect(user?.pseudo).not.toBe("Usurpateur");
      if (user?.pseudo === "Zorro") expect(user.color).toBeTruthy();
    }

    owner.provider.destroy();
    guest.provider.destroy();
  });

  it("persistance : yjs_state + content_md en base, rechargement à la reconnexion", async () => {
    const docId = await createDoc("Mémoire");
    const owner = connectUser(alice.cookie, docId);
    await synced(owner);

    const text = owner.ydoc.getText("default");
    text.insert(0, "Mémoire persistante\n");

    // Debounce de persistance (2 s) → flush explicite de secours.
    await sleep(2_300);
    collab.hocuspocus.flushPendingStores();

    const stored = (await until(
      async () => {
        const { rows } = await pool.query<{ content_md: string | null; yjs_state: Buffer | null }>(
          "SELECT content_md, yjs_state FROM documents WHERE id = $1",
          [docId],
        );
        return rows[0] ?? null;
      },
      (row) => row !== null && row.content_md === "Mémoire persistante\n" && row.yjs_state !== null,
      10_000,
    ))!;
    expect(stored.yjs_state!.byteLength).toBeGreaterThan(0);

    owner.provider.destroy();
    await sleep(300);

    // Reconnexion : le contenu est rechargé depuis yjs_state (fetch).
    const owner2 = connectUser(alice.cookie, docId);
    await synced(owner2);
    expect(owner2.ydoc.getText("default").toString()).toBe("Mémoire persistante\n");
    owner2.provider.destroy();
  });

  it("nettoyage inter-tests", async () => {
    await truncateAll(pool);
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
    bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
    expect(true).toBe(true);
  });
});