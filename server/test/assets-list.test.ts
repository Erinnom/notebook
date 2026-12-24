/**
 * test/assets-list.test.ts — `GET /api/documents/:id/assets` (listing des
 * images pour l'arborescence latérale du SPA) : propriétaire, partage read,
 * partage write, sans auth, jeton d'un autre document. Conteneurs réels
 * (pg + redis) — même fixture que les autres suites.
 *
 * Depuis le bug 2026-12-24 le listing est périmètre PROJET (images du document
 * OUVERT + documents frères) et chaque item porte son `documentId` : les
 * fixtures utilisent des projets dédiés pour que chaque test reste isolé.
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
  documentId?: string;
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

  /** Partage porté par le PROJET du document (décision D17). */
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

  /** Nouveau projet + document dedans (pour tester l'appartenance projet). */
  async function createProjectDoc(title: string): Promise<{ projectId: string; docId: string }> {
    const project = await apiCall(app, "POST", "/api/projects", { session: alice, body: { name: title } });
    expect(project.statusCode).toBe(201);
    const projectId = project.json().id as string;
    const doc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title, projectId },
    });
    expect(doc.statusCode).toBe(201);
    return { projectId, docId: doc.json().id as string };
  }

  it("propriétaire → 200 + contenu (tri création croissant, champs du contrat)", async () => {
    const { docId } = await createProjectDoc("Projet listing");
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
      expect(Object.keys(item).sort()).toEqual([
        "byteSize",
        "createdAt",
        "documentId",
        "filename",
        "id",
        "mime",
      ]);
      // Images du document ouvert : documentId == document ouvert.
      expect(item.documentId).toBe(docId);
      expect(new Date(item.createdAt).toISOString()).toBe(item.createdAt);
    }
    // Tri stable : création croissante.
    expect(items[0]!.createdAt <= items[1]!.createdAt).toBe(true);
  });

  it("document sans image → 200 + liste vide", async () => {
    // Projet dédié : le périmètre projet (bug 2026-12-24) ne doit rien renvoyer
    // quand le projet ne contient aucune image.
    const { docId } = await createProjectDoc("Projet vide");
    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`, { session: alice });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("partage read → 200 (un lecteur voit les images)", async () => {
    const { docId } = await createProjectDoc("Projet partagé lecture");
    await uploadPng(docId, "lecture.png");
    const share = await createShare(docId, "read");

    const res = await apiCall(app, "GET", `/api/documents/${docId}/assets`, {
      headers: { "x-share-token": share.json().token as string },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json() as AssetSummary[];
    expect(items).toHaveLength(1);
    expect(items[0]!.filename).toBe("lecture.png");
    expect(items[0]!.documentId).toBe(docId);
  });

  it("partage write → 200", async () => {
    const { docId } = await createProjectDoc("Projet partagé écriture");
    await uploadPng(docId, "ecriture.png");
    const share = await createShare(docId, "write");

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

  it("jeton d'un AUTRE projet → 403 ; même projet → 200 ; jeton malformed → 403", async () => {
    const docA = await createDoc("Doc A");
    await uploadPng(docA, "a.png");
    // Doc B dans un AUTRE projet : le partage porté par le projet de B ne
    // donne pas accès aux images de A (décision D17).
    const b = await createProjectDoc("Projet B");
    await uploadPng(b.docId, "b.png");

    const shareB = await createShare(b.docId, "read");
    const foreign = await apiCall(app, "GET", `/api/documents/${docA}/assets`, {
      headers: { "x-share-token": shareB.json().token as string },
    });
    expect(foreign.statusCode).toBe(403);

    // Un AUTRE document du MÊME projet que le partage → accès (D17).
    const docC = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc C même projet", projectId: b.projectId },
    });
    expect(docC.statusCode).toBe(201);
    await uploadPng(docC.json().id as string, "c.png");
    const sameProject = await apiCall(app, "GET", `/api/documents/${docC.json().id}/assets`, {
      headers: { "x-share-token": shareB.json().token as string },
    });
    expect(sameProject.statusCode).toBe(200);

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