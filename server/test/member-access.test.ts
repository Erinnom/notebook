/**
 * test/member-access.test.ts — bugs d'accès/périmètre corrigés le
 * 2026-12-24 (post-V1.1.0) :
 *
 *  1. `myRole` sur GET /api/documents/:id — le front calculait la lecture
 *     seule avec `ownerId !== user.id` seul : un membre « write » voyait un
 *     document en lecture seule. Le rôle EFFECTIF (owner implicite ou rôle
 *     membre, D26) est désormais exposé.
 *  2. Visibilité PROPRIÉTAIRE — un document créé par un membre dans le projet
 *     du propriétaire lui était invisible (le propriétaire n'est pas « membre »
 *     de son propre projet : `listDocuments` ne couvrait que possédé +
 *     adhésion membre).
 *  3. Assets inter-documents — le listing et le manifeste de rendu sont
 *     périmètre PROJET : une `asset:<id>` d'un document frère du même projet
 *     résout (aperçu + PDF), et renommage/suppression d'une image frère sont
 *     autorisés depuis la route de n'importe quel document du projet.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

let env: TestEnv;
let app: TestEnv["app"];
let pool: TestEnv["pool"];
let alice: Session; // propriétaire
let bob: Session; // membre write
let carol: Session; // tierce personne (aucun accès)

beforeAll(async () => {
  env = await startTestEnv();
  app = env.app;
  pool = env.pool;
});

afterAll(async () => {
  await stopTestEnv(env);
});

beforeEach(async () => {
  await truncateAll(pool);
  alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
  bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
  carol = await registerSession(app, "carol@test.local", "carol-password-1", "Carol");
});

/** Projet d'Alice + deux documents (un par document testé). */
async function aliceProject(): Promise<{ projectId: string; docA: string; docB: string }> {
  const project = await apiCall(app, "POST", "/api/projects", {
    session: alice,
    body: { name: "Projet Alice" },
  });
  expect(project.statusCode).toBe(201);
  const projectId = project.json().id as string;
  const docA = await apiCall(app, "POST", "/api/documents", {
    session: alice,
    body: { title: "Doc A", projectId },
  });
  expect(docA.statusCode).toBe(201);
  const docB = await apiCall(app, "POST", "/api/documents", {
    session: alice,
    body: { title: "Doc B", projectId },
  });
  expect(docB.statusCode).toBe(201);
  return { projectId, docA: docA.json().id as string, docB: docB.json().id as string };
}

async function addMember(projectId: string, email: string, role: "read" | "write" | "manage"): Promise<void> {
  const res = await apiCall(app, "POST", `/api/projects/${projectId}/members`, {
    session: alice,
    body: { email, role },
  });
  expect(res.statusCode).toBe(201);
}

/** Téléverse une image sur un document ; retourne son id. */
async function uploadAsset(documentId: string, session: Session, filename = "img.png"): Promise<string> {
  const mp = multipartBody([{ filename, contentType: "image/png", data: PNG_1X1 }]);
  const res = await apiCall(app, "POST", `/api/documents/${documentId}/assets`, {
    session,
    headers: { "content-type": mp.contentType },
    body: mp.body,
  });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

describe("myRole sur GET /api/documents/:id (bug d'accès 2026-12-24)", () => {
  it("propriétaire → owner ; membre write → write ; membre read → read", async () => {
    const { projectId, docA } = await aliceProject();
    await addMember(projectId, "bob@test.local", "write");

    const ownerView = await apiCall(app, "GET", `/api/documents/${docA}`, { session: alice });
    expect(ownerView.statusCode).toBe(200);
    expect(ownerView.json().myRole).toBe("owner");

    const writeView = await apiCall(app, "GET", `/api/documents/${docA}`, { session: bob });
    expect(writeView.statusCode).toBe(200);
    expect(writeView.json().myRole).toBe("write");

    await apiCall(app, "PATCH", `/api/projects/${projectId}/members/${bob.userId}`, {
      session: alice,
      body: { role: "read" },
    });
    const readView = await apiCall(app, "GET", `/api/documents/${docA}`, { session: bob });
    expect(readView.statusCode).toBe(200);
    expect(readView.json().myRole).toBe("read");
  });

  it("le PATCH renvoie aussi le rôle effectif (l'état du front ne régresse pas)", async () => {
    const { projectId, docA } = await aliceProject();
    await addMember(projectId, "bob@test.local", "write");

    const patched = await apiCall(app, "PATCH", `/api/documents/${docA}`, {
      session: bob,
      body: { title: "Doc A bis" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ title: "Doc A bis", myRole: "write" });
  });
});

describe("visibilité propriétaire (bug 2026-12-24)", () => {
  it("un document créé par un membre dans SON projet apparaît au propriétaire", async () => {
    const { projectId, docA } = await aliceProject();
    await addMember(projectId, "bob@test.local", "write");

    // Bob crée un document dans le projet d'Alice.
    const created = await apiCall(app, "POST", "/api/documents", {
      session: bob,
      body: { title: "Doc de Bob", projectId },
    });
    expect(created.statusCode).toBe(201);
    const newDocId = created.json().id as string;

    // Le listing filtré par projet d'Alice le contient.
    const list = await apiCall(app, "GET", `/api/documents?projectId=${projectId}`, { session: alice });
    expect(list.statusCode).toBe(200);
    const ids = (list.json().items as Array<{ id: string }>).map((d) => d.id);
    expect(ids).toContain(docA);
    expect(ids).toContain(newDocId);

    // Le listing global d'Alice aussi (aucun filtre projet).
    const all = await apiCall(app, "GET", "/api/documents", { session: alice });
    expect((all.json().items as Array<{ id: string }>).map((d) => d.id)).toContain(newDocId);

    // Et le document est accessible en GET pour Alice (rôle owner implicite).
    const get = await apiCall(app, "GET", `/api/documents/${newDocId}`, { session: alice });
    expect(get.statusCode).toBe(200);
    expect(get.json().myRole).toBe("owner");
  });
});

describe("assets inter-documents — périmètre projet (bug 2026-12-24)", () => {
  it("le listing d'un document inclut les images des documents frères, avec documentId", async () => {
    const { docA, docB } = await aliceProject();
    const assetB = await uploadAsset(docB, alice, "frere.png");

    const list = await apiCall(app, "GET", `/api/documents/${docA}/assets`, { session: alice });
    expect(list.statusCode).toBe(200);
    const items = list.json() as Array<{ id: string; documentId: string; filename: string }>;
    expect(items.map((a) => a.id)).toContain(assetB);
    const sibling = items.find((a) => a.id === assetB);
    expect(sibling?.documentId).toBe(docB);
    expect(sibling?.filename).toBe("frere.png");
  });

  it("les images d'un AUTRE projet ne débordent pas", async () => {
    const { docA } = await aliceProject();
    // Projet séparé d'Alice (autre document, autre projet).
    const other = await apiCall(app, "POST", "/api/projects", {
      session: alice,
      body: { name: "Autre projet" },
    });
    const otherDoc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc C", projectId: other.json().id as string },
    });
    const assetC = await uploadAsset(otherDoc.json().id as string, alice, "c.png");

    const list = await apiCall(app, "GET", `/api/documents/${docA}/assets`, { session: alice });
    const ids = (list.json() as Array<{ id: string }>).map((a) => a.id);
    expect(ids).not.toContain(assetC);
  });

  it("renommage + suppression d'une image frère depuis la route d'un document du même projet", async () => {
    const { docA, docB } = await aliceProject();
    const assetB = await uploadAsset(docB, alice);

    const renamed = await apiCall(app, "PATCH", `/api/documents/${docA}/assets/${assetB}`, {
      session: alice,
      body: { filename: "renommee.png" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ filename: "renommee.png", documentId: docB });

    // L'image frère est bien renommée côté document propriétaire.
    const listB = await apiCall(app, "GET", `/api/documents/${docB}/assets`, { session: alice });
    expect((listB.json() as Array<{ filename: string }>).map((a) => a.filename)).toContain("renommee.png");

    const removed = await apiCall(app, "DELETE", `/api/documents/${docA}/assets/${assetB}`, {
      session: alice,
    });
    expect(removed.statusCode).toBe(204);
    const afterList = await apiCall(app, "GET", `/api/documents/${docB}/assets`, { session: alice });
    expect(afterList.json()).toHaveLength(0);
  });

  it("image d'un AUTRE projet → 404 via la route du premier", async () => {
    const { docA } = await aliceProject();
    // `ensureDefaultProject` retourne le PREMIER projet d'Alice — le document
    // « hors projet » doit donc vivre dans un SECOND projet explicite.
    const other = await apiCall(app, "POST", "/api/projects", {
      session: alice,
      body: { name: "Autre projet" },
    });
    const otherDoc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc C", projectId: other.json().id as string },
    });
    const assetOther = await uploadAsset(otherDoc.json().id as string, alice);

    const res = await apiCall(app, "PATCH", `/api/documents/${docA}/assets/${assetOther}`, {
      session: alice,
      body: { filename: "x.png" },
    });
    expect(res.statusCode).toBe(404);

    const del = await apiCall(app, "DELETE", `/api/documents/${docA}/assets/${assetOther}`, {
      session: alice,
    });
    expect(del.statusCode).toBe(404);
  });

  it("le manifeste de rendu résout les asset:<id> inter-documents (aperçu + PDF)", async () => {
    const { docA, docB } = await aliceProject();
    const assetB = await uploadAsset(docB, alice, "frere.png");

    // Rendu de docA référençant une image de docB (même projet).
    const rendered = await apiCall(app, "POST", `/api/documents/${docA}/render`, {
      session: alice,
      body: { format: "html", markdown: `![frere](asset:${assetB})` },
    });
    expect(rendered.statusCode).toBe(202);
    const jobId = rendered.json().jobId as string;

    const job = await env.deps.queue.getJob(jobId);
    expect(job).toBeTruthy();
    const assets = (job?.data as { assets: Array<{ id: string; relPath: string }> }).assets;
    expect(assets.map((a) => a.id)).toContain(assetB);
    // Le chemin de stockage suit le document PROPRIÉTAIRE de l'image
    // (`relPath` = storage_path sans le préfixe `uploads/`).
    const manifestEntry = assets.find((a) => a.id === assetB);
    expect(manifestEntry?.relPath).toBe(`${docB}/${assetB}.png`);
  });

  it("membre write : listing + upload + référence inter-documents fonctionnent", async () => {
    const { projectId, docA } = await aliceProject();
    await addMember(projectId, "bob@test.local", "write");
    const assetB = await uploadAsset(docA, bob, "bob.png");

    const list = await apiCall(app, "GET", `/api/documents/${docA}/assets`, { session: bob });
    expect(list.statusCode).toBe(200);
    expect((list.json() as Array<{ id: string }>).map((a) => a.id)).toContain(assetB);
  });

  it("invité : le listing projet (jeton) inclut les images frères", async () => {
    const { projectId, docA, docB } = await aliceProject();
    const assetB = await uploadAsset(docB, alice, "frere.png");

    const share = await apiCall(app, "POST", `/api/projects/${projectId}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    expect(share.statusCode).toBe(201);
    const token = share.json().token as string;

    const list = await apiCall(app, "GET", `/api/documents/${docA}/assets`, {
      headers: { "x-share-token": token },
    });
    expect(list.statusCode).toBe(200);
    const items = list.json() as Array<{ id: string; documentId: string }>;
    expect(items.map((a) => a.id)).toContain(assetB);
    expect(items.find((a) => a.id === assetB)?.documentId).toBe(docB);
  });

  it("Carol (sans accès) : 404 sur le listing d'un document du projet", async () => {
    const { docA } = await aliceProject();
    const res = await apiCall(app, "GET", `/api/documents/${docA}/assets`, { session: carol });
    expect(res.statusCode).toBe(404);
  });
});