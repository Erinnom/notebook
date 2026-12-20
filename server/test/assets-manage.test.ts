/**
 * test/assets-manage.test.ts — renommage et suppression des images
 * (`PATCH`/`DELETE /api/documents/:id/assets/:assetId`, openapi renameAsset /
 * deleteAsset) : garde propriétaire OU partage write (D17), nom d'affichage
 * seul (aucun recalage markdown), purge du fichier, 404/400. Conteneurs
 * réels (pg + redis) — même fixture que les autres suites.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiCall,
  multipartBody,
  PNG_1X1,
  registerSession,
  startTestEnv,
  stopTestEnv,
  type Session,
  type TestEnv,
} from "./helpers.js";

describe("PATCH/DELETE /api/documents/:id/assets/:assetId", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let alice: Session;

  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
    alice = await registerSession(app, "alice-manage@test.local", "alice-password-1", "Alice");
  });

  afterAll(async () => {
    await env.stop();
  });

  async function createDoc(title: string): Promise<string> {
    const res = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title } });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  async function uploadPng(documentId: string, filename: string): Promise<string> {
    const mp = multipartBody([{ filename, contentType: "image/png", data: PNG_1X1 }]);
    const res = await apiCall(app, "POST", `/api/documents/${documentId}/assets`, {
      session: alice,
      body: mp.body,
      headers: { "content-type": mp.contentType },
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  async function createShare(docId: string, role: "read" | "write") {
    const doc = await apiCall(app, "GET", `/api/documents/${docId}`, { session: alice });
    expect(doc.statusCode).toBe(200);
    const res = await apiCall(app, "POST", `/api/projects/${doc.json().projectId}/shares`, {
      session: alice,
      body: { role },
    });
    expect(res.statusCode).toBe(201);
    return res;
  }

  it("propriétaire → renommage (nom d'affichage seul) puis listing mis à jour", async () => {
    const docId = await createDoc("Doc renommage");
    const assetId = await uploadPng(docId, "avant.png");

    const res = await apiCall(app, "PATCH", `/api/documents/${docId}/assets/${assetId}`, {
      session: alice,
      body: { filename: "apres.png" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().filename).toBe("apres.png");

    // Les références markdown suivent l'ID : inchangées après renommage.
    const list = await apiCall(app, "GET", `/api/documents/${docId}/assets`, { session: alice });
    const items = list.json() as Array<{ id: string; filename: string }>;
    expect(items[0]!.filename).toBe("apres.png");
    expect(items[0]!.id).toBe(assetId);
  });

  it("nom vidé ou trop long → 400", async () => {
    const docId = await createDoc("Doc bornes");
    const assetId = await uploadPng(docId, "borne.png");

    const empty = await apiCall(app, "PATCH", `/api/documents/${docId}/assets/${assetId}`, {
      session: alice,
      body: { filename: "   " },
    });
    expect(empty.statusCode).toBe(400);

    const long = await apiCall(app, "PATCH", `/api/documents/${docId}/assets/${assetId}`, {
      session: alice,
      body: { filename: "x".repeat(201) },
    });
    expect(long.statusCode).toBe(400);
  });

  it("image inconnue → 404 (PATCH et DELETE)", async () => {
    const docId = await createDoc("Doc inconnu");
    const missing = "00000000-0000-0000-0000-000000000000";

    const patched = await apiCall(app, "PATCH", `/api/documents/${docId}/assets/${missing}`, {
      session: alice,
      body: { filename: "fantome.png" },
    });
    expect(patched.statusCode).toBe(404);

    const deleted = await apiCall(app, "DELETE", `/api/documents/${docId}/assets/${missing}`, {
      session: alice,
    });
    expect(deleted.statusCode).toBe(404);
  });

  it("invité write → renommage + suppression ; invité read → 403 ; sans jeton → 401", async () => {
    const docId = await createDoc("Doc invité");
    const writeId = await uploadPng(docId, "write.png");
    const readId = await uploadPng(docId, "read.png");
    const writeShare = await createShare(docId, "write");
    const readShare = await createShare(docId, "read");
    const writeToken = writeShare.json().token as string;
    const readToken = readShare.json().token as string;

    const renamed = await apiCall(app, "PATCH", `/api/documents/${docId}/assets/${writeId}`, {
      headers: { "x-share-token": writeToken },
      body: { filename: "write-renamed.png" },
    });
    expect(renamed.statusCode).toBe(200);

    const readRenamed = await apiCall(app, "PATCH", `/api/documents/${docId}/assets/${readId}`, {
      headers: { "x-share-token": readToken },
      body: { filename: "read-renamed.png" },
    });
    expect(readRenamed.statusCode).toBe(403);

    const deleted = await apiCall(app, "DELETE", `/api/documents/${docId}/assets/${writeId}`, {
      headers: { "x-share-token": writeToken },
    });
    expect(deleted.statusCode).toBe(204);

    // La ligne et le fichier sont partis : le service image renvoie 404.
    const served = await apiCall(app, "GET", `/api/assets/${writeId}`, {
      headers: { "x-share-token": writeToken },
    });
    expect(served.statusCode).toBe(404);

    // Anonyme sans jeton : le double-submit CSRF intercepte AVANT la garde
    // d'authentification (convention existante — hors /api/s/*), d'où 403.
    const anonymous = await apiCall(app, "DELETE", `/api/documents/${docId}/assets/${readId}`);
    expect(anonymous.statusCode).toBe(403);
  });
});