/**
 * test/assets-list.test.ts — `GET /api/documents/:id/assets` (listing des
 * images pour l'arborescence latérale du SPA) : propriétaire, partage read,
 * partage write, sans auth, jeton d'un autre document. Conteneurs réels
 * (pg + redis) — même fixture que les autres suites.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiCall,
  multipartBody,
  PNG_1X1,
  registerSession,
  startTestEnv,
  stopTestEnv,
  truncateAll,
  type Session,
  type TestEnv,
} from "./helpers.js";

interface AssetSummary {
  id: string;
  filename: string;
  mime: string;
  byteSize: number;
  createdAt: string;
}

describe("GET /api/documents/:id/assets", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let pool: TestEnv["pool"];
  let alice: Session;

  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
    pool = env.pool;
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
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

  it("propriétaire → 200 + contenu (tri création croissant, champs du contrat)", async () => {
    const docId = await createDoc("Doc listing");
    const firstId = await uploadPng(docId, "premiere.png");
    const secondId = await uploadPng(docId, "seconde.png");

    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`, { session: alice });
    expect(res.statusCode).toBe(200);
    const items = res.json() as AssetSummary[];
    expect(Array.isArray(items)).toBe(true);
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.id).sort()).toEqual([firstId, secondId].sort());
    for (const item of items) {
      expect(item.mime).toBe("image/png");
      expect(item.byteSize).toBe(PNG_1X1.byteLength);
      expect(typeof item.filename).toBe("string");
      // Champs EXACTS du contrat AssetSummary (ni sha256, ni storage_path).
      expect(Object.keys(item).sort()).toEqual(["byteSize", "createdAt", "filename", "id", "mime"]);
      expect(new Date(item.createdAt).toISOString()).toBe(item.createdAt);
    }
    // Tri stable : création croissante.
    expect(items[0]!.createdAt <= items[1]!.createdAt).toBe(true);
  });

  it("document sans image → 200 + liste vide", async () => {
    const docId = await createDoc("Doc vide");
    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`, { session: alice });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("partage read → 200 (un lecteur voit les images)", async () => {
    const docId = await createDoc("Doc partagé lecture");
    await uploadPng(docId, "lecture.png");
    const share = await apiCall(app, "POST", `/api/documents/${docId}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    expect(share.statusCode).toBe(201);

    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`, {
      headers: { "x-share-token": share.json().token as string },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json() as AssetSummary[];
    expect(items).toHaveLength(1);
    expect(items[0]!.filename).toBe("lecture.png");
  });

  it("partage write → 200", async () => {
    const docId = await createDoc("Doc partagé écriture");
    await uploadPng(docId, "ecriture.png");
    const share = await apiCall(app, "POST", `/api/documents/${docId}/shares`, {
      session: alice,
      body: { role: "write" },
    });
    expect(share.statusCode).toBe(201);

    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`, {
      headers: { "x-share-token": share.json().token as string },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(1);
  });

  it("sans session ni jeton → 401", async () => {
    const docId = await createDoc("Doc anonyme");
    await uploadPng(docId, "anonyme.png");
    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthorized");
  });

  it("jeton d'un AUTRE document → 403 ; jeton malformed → 403", async () => {
    const docA = await createDoc("Doc A");
    const docB = await createDoc("Doc B");
    await uploadPng(docA, "a.png");
    await uploadPng(docB, "b.png");

    const shareB = await apiCall(app, "POST", `/api/documents/${docB}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    const foreign = await apiCall(app, "GET", `/api/documents/${docA}/assets`, {
      headers: { "x-share-token": shareB.json().token as string },
    });
    expect(foreign.statusCode).toBe(403);

    const malformed = await apiCall(app, "GET", `/api/documents/${docA}/assets`, {
      headers: { "x-share-token": "pas-un-jeton-43" },
    });
    expect(malformed.statusCode).toBe(403);
  });

  it("document inconnu → 404", async () => {
    const res = await apiCall(app, "GET", `/api/documents/00000000-0000-0000-0000-000000000000/assets`, {
      session: alice,
    });
    expect(res.statusCode).toBe(404);
  });

  it("nettoyage inter-tests", async () => {
    await truncateAll(pool);
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
    expect(true).toBe(true);
  });
});