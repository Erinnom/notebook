/**
 * test/rights.test.ts — matrice d'autorisation (API HTTP) :
 * sessions, CSRF, propriété, partages (rôle, révocation, limites),
 * assets par jeton, droits de rendu. Conteneurs réels (pg + redis).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import {
  apiCall,
  bootCsrf,
  PNG_1X1,
  registerSession,
  multipartBody,
  startTestEnv,
  stopTestEnv,
  truncateAll,
  type Session,
  type TestEnv,
} from "./helpers.js";

describe("droits & permissions", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let pool: TestEnv["pool"];
  let alice: Session;
  let bob: Session;

  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
    pool = env.pool;
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
    bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
  });

  afterAll(async () => {
    await env.stop();
  });

  /** Le projet porteur du document (décision D17). */
  async function projectOf(session: Session, docId: string): Promise<string> {
    const res = await apiCall(app, "GET", `/api/documents/${docId}`, { session });
    expect(res.statusCode).toBe(200);
    return res.json().projectId as string;
  }

  /** Partage créé sur le PROJET du document donné. */
  async function shareOf(session: Session, docId: string, role: "read" | "write") {
    const projectId = await projectOf(session, docId);
    const res = await apiCall(app, "POST", `/api/projects/${projectId}/shares`, { session, body: { role } });
    expect(res.statusCode).toBe(201);
    return res;
  }

  /* ------------------------------------------------------------- auth */

  it("register → me → login → logout → me 401", async () => {
    const carole = await registerSession(app, "carole@test.local", "carole-password-1", "Carole");
    const me = await apiCall(app, "GET", "/api/auth/me", { session: carole });
    expect(me.statusCode).toBe(200);
    expect(me.json().pseudo).toBe("Carole");

    const login = await apiCall(app, "POST", "/api/auth/login", {
      session: carole,
      body: { email: "carole@test.local", password: "carole-password-1" },
    });
    expect(login.statusCode).toBe(200);

    // Mutation anonyme : le double-submit CSRF s'applique par design à tout
    // /api/* mutateur (app.ts) — bootstrap du jeton puis rejeu, sinon 403.
    const bootBad = await bootCsrf(app);
    const badLogin = await apiCall(app, "POST", "/api/auth/login", {
      headers: { cookie: `_csrf=${bootBad.csrfValue}`, "x-csrf-token": bootBad.csrf },
      body: { email: "carole@test.local", password: "faux-mot-de-passe" },
    });
    expect(badLogin.statusCode).toBe(401);
    expect(badLogin.json().error.code).toBe("unauthorized");

    const logout = await apiCall(app, "POST", "/api/auth/logout", { session: carole });
    expect(logout.statusCode).toBe(204);
    const afterLogout = await apiCall(app, "GET", "/api/auth/me", { session: carole });
    expect(afterLogout.statusCode).toBe(401);
  });

  it("me sans cookie → 401 ; email en double → 409", async () => {
    const anon = await apiCall(app, "GET", "/api/auth/me");
    expect(anon.statusCode).toBe(401);

    const boot = await bootCsrf(app);
    const dup = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: { cookie: `_csrf=${boot.csrfValue}`, "x-csrf-token": boot.csrf },
      payload: { email: "alice@test.local", password: "alice-password-1", pseudo: "Alice2" },
    });
    expect(dup.statusCode).toBe(409);
  });

  /* ------------------------------------------------------------- CSRF */

  it("CSRF : mutation sans jeton → 403 ; avec jeton → 201", async () => {
    const sansJeton = await app.inject({
      method: "POST",
      url: "/api/documents",
      headers: { cookie: alice.cookie.split(";")[0] }, // nb_session seul, pas de _csrf
      payload: { title: "Sans CSRF" },
    });
    expect(sansJeton.statusCode).toBe(403);

    const fauxJeton = await app.inject({
      method: "POST",
      url: "/api/documents",
      headers: { cookie: alice.cookie, "x-csrf-token": "jeton-invalide-xx" },
      payload: { title: "Faux jeton" },
    });
    expect(fauxJeton.statusCode).toBe(403);

    const avecJeton = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Avec CSRF" },
    });
    expect(avecJeton.statusCode).toBe(201);
  });

  it("invités /api/s/* exemptés de CSRF", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc invité" } });
    const share = await shareOf(alice, doc.json().id as string, "read");

    // Aucun cookie ni jeton CSRF : le jeton de partage est la preuve.
    const res = await apiCall(app, "GET", `/api/s/${share.json().token}`);
    expect(res.statusCode).toBe(200);
    // D17 : la résolution porte sur le PROJET et liste ses documents.
    expect(res.json().projectId).toBe(doc.json().projectId);
    expect(res.json().documents.map((d: { id: string }) => d.id)).toContain(doc.json().id);
  });

  /* --------------------------------------------------- documents/props */

  it("propriété : B ne voit pas le doc de A (404) ni ne le modifie (403)", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc A" } });
    const id = doc.json().id as string;

    const bGet = await apiCall(app, "GET", `/api/documents/${id}`, { session: bob });
    expect(bGet.statusCode).toBe(404);

    const bPatch = await apiCall(app, "PATCH", `/api/documents/${id}`, { session: bob, body: { title: "Piraté" } });
    expect(bPatch.statusCode).toBe(403);

    const bDelete = await apiCall(app, "DELETE", `/api/documents/${id}`, { session: bob });
    expect(bDelete.statusCode).toBe(403);

    const bShare = await apiCall(app, "POST", `/api/projects/${await projectOf(alice, id)}/shares`, {
      session: bob,
      body: { role: "write" },
    });
    // Le projet de A est invisible pour B : 404 (confidentialité D16).
    expect(bShare.statusCode).toBe(404);

    // La liste de B ne contient pas le doc de A.
    const list = await apiCall(app, "GET", "/api/documents", { session: bob });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((i: { id: string }) => i.id)).not.toContain(id);
  });

  it("révocation d'un partage : /api/s → 410, asset → 403", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc révocable" } });
    const docId = doc.json().id as string;

    const mp = multipartBody([{ filename: "pixel.png", contentType: "image/png", data: PNG_1X1 }]);
    const upload = await apiCall(app, "POST", `/api/documents/${docId}/assets`, {
      session: alice,
      body: mp.body,
      headers: { "content-type": mp.contentType },
    });
    expect(upload.statusCode).toBe(201);
    const assetId = upload.json().id as string;

    const share = await shareOf(alice, docId, "read");
    const token = share.json().token as string;
    const projectId = await projectOf(alice, docId);

    // Invité : résout + télécharge l'asset via X-Share-Token.
    const resolve = await apiCall(app, "GET", `/api/s/${token}`);
    expect(resolve.statusCode).toBe(200);
    const asset = await apiCall(app, "GET", `/api/assets/${assetId}`, {
      headers: { "x-share-token": token },
    });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toBe("image/png");

    // Révocation (portée PROJET — décision D17).
    const revoke = await apiCall(app, "DELETE", `/api/projects/${projectId}/shares/${share.json().id}`, {
      session: alice,
    });
    expect(revoke.statusCode).toBe(204);

    const gone = await apiCall(app, "GET", `/api/s/${token}`);
    expect(gone.statusCode).toBe(410);
    expect(gone.json().error.code).toBe("gone");

    const assetGone = await apiCall(app, "GET", `/api/assets/${assetId}`, {
      headers: { "x-share-token": token },
    });
    expect(assetGone.statusCode).toBe(403);

    // Idempotence : une seconde révocation → 204 sans effet.
    const again = await apiCall(app, "DELETE", `/api/projects/${projectId}/shares/${share.json().id}`, {
      session: alice,
    });
    expect(again.statusCode).toBe(204);
  });

  it("asset : jeton d'un AUTRE projet → 403 ; sans preuve → 403 ; propriétaire → 200", async () => {
    const docA = await apiCall(app, "POST", "/api/documents", { session: alice, body: {} });
    // Doc B dans un AUTRE projet : sous D17, un partage par document du même
    // projet donnerait accès — il faut un projet distinct pour tester la garde.
    const projectB = await apiCall(app, "POST", "/api/projects", { session: alice, body: { name: "Projet B" } });
    const docB = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc B", projectId: projectB.json().id as string },
    });
    const mp = multipartBody([{ filename: "p.png", contentType: "image/png", data: PNG_1X1 }]);
    const upload = await apiCall(app, "POST", `/api/documents/${docA.json().id}/assets`, {
      session: alice,
      body: mp.body,
      headers: { "content-type": mp.contentType },
    });
    expect(upload.statusCode).toBe(201);
    const assetId = upload.json().id as string;

    const shareB = await shareOf(alice, docB.json().id as string, "read");
    const wrongDoc = await apiCall(app, "GET", `/api/assets/${assetId}`, {
      headers: { "x-share-token": shareB.json().token as string },
    });
    expect(wrongDoc.statusCode).toBe(403);

    // Même projet que le partage (docA) → accès via jeton (D17).
    const docC = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc C" } });
    const shareA = await shareOf(alice, docA.json().id as string, "read");
    const sameProject = await apiCall(app, "GET", `/api/assets/${assetId}`, {
      headers: { "x-share-token": shareA.json().token as string },
    });
    expect(sameProject.statusCode).toBe(200);
    expect(Buffer.from(sameProject.rawPayload).equals(PNG_1X1)).toBe(true);

    const noProof = await apiCall(app, "GET", `/api/assets/${assetId}`);
    expect(noProof.statusCode).toBe(403);
  });

  it("upload d'images : invité en écriture → 201 ; lecture → 403 ; sans jeton → 401", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc upload invité" } });
    const docId = doc.json().id as string;
    // Client invité vierge : bootstrap CSRF double-submit (le chemin n'est pas /api/s/*).
    const boot = await bootCsrf(app);

    const writeShare = await shareOf(alice, docId, "write");
    const writeToken = writeShare.json().token as string;

    const mp = multipartBody([{ filename: "invite.png", contentType: "image/png", data: PNG_1X1 }]);
    const ok = await app.inject({
      method: "POST",
      url: `/api/documents/${docId}/assets`,
      headers: {
        cookie: `_csrf=${boot.csrfValue}`,
        "x-csrf-token": boot.csrf,
        "x-share-token": writeToken,
        "content-type": mp.contentType,
      },
      payload: mp.body,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().mime).toBe("image/png");

    // Partage en lecture seule → upload refusé.
    const readShare = await shareOf(alice, docId, "read");
    const readUpload = await app.inject({
      method: "POST",
      url: `/api/documents/${docId}/assets`,
      headers: {
        cookie: `_csrf=${boot.csrfValue}`,
        "x-csrf-token": boot.csrf,
        "x-share-token": readShare.json().token as string,
        "content-type": mp.contentType,
      },
      payload: mp.body,
    });
    expect(readUpload.statusCode).toBe(403);

    // Ni session, ni jeton → 401.
    const anon = await app.inject({
      method: "POST",
      url: `/api/documents/${docId}/assets`,
      headers: {
        cookie: `_csrf=${boot.csrfValue}`,
        "x-csrf-token": boot.csrf,
        "content-type": mp.contentType,
      },
      payload: mp.body,
    });
    expect(anon.statusCode).toBe(401);

    // L'asset téléversé par l'invité est service par son jeton.
    const served = await apiCall(app, "GET", `/api/assets/${ok.json().id as string}`, {
      headers: { "x-share-token": writeToken },
    });
    expect(served.statusCode).toBe(200);
  });

  it("limite de 50 partages par projet → 409", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Populaire" } });
    const projectId = await projectOf(alice, doc.json().id as string);
    for (let i = 0; i < 50; i += 1) {
      await pool.query(
        "INSERT INTO shares (project_id, created_by, token_hash, role) VALUES ($1, $2, $3, 'read')",
        [projectId, alice.userId, crypto.randomBytes(32)],
      );
    }
    const overflow = await apiCall(app, "POST", `/api/projects/${projectId}/shares`, {
      session: alice,
      body: { role: "write" },
    });
    expect(overflow.statusCode).toBe(409);
  });

  it("rendu : B sur le doc de A sans partage → 403", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Privé" } });
    const res = await apiCall(app, "POST", `/api/documents/${doc.json().id}/render`, {
      session: bob,
      body: { format: "html", markdown: "# Test" },
    });
    expect(res.statusCode).toBe(403);

    const status = await apiCall(app, "GET", `/api/documents/${doc.json().id}/renders/inexistant`, {
      session: bob,
    });
    expect(status.statusCode).toBe(404);
  });

  it("nettoyage inter-tests", async () => {
    await truncateAll(pool);
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
    bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
    expect(true).toBe(true);
  });
});