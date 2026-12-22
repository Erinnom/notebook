/**
 * test/members.test.ts — partage de projets entre utilisateurs inscrits
 * (décision D26) :
 *  - ajout / liste / changement de rôle / retrait de membres (owner|manage) ;
 *  - « Partagés avec moi » (GET /api/projects/shared) ;
 *  - matrice d'accès aux documents selon le rôle (read/write/manage) ;
 *  - confidentialité D16 : projet sans accès → 404 ;
 *  - quitter un projet (DELETE …/members/me) ;
 *  - transfert de propriété (l'ancien propriétaire devient membre « manage ») ;
 *  - suppression du projet : propriétaire uniquement, adhésions en cascade.
 *
 * Conteneurs réels (nb-pg / nb-redis) via la fixture partagée.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  apiCall,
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
let bob: Session; // membre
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

/** Projet d'Alice avec un document. */
async function aliceProjectWithDoc(): Promise<{ projectId: string; docId: string }> {
  const project = await apiCall(app, "POST", "/api/projects", {
    session: alice,
    body: { name: "Projet Alice" },
  });
  expect(project.statusCode).toBe(201);
  const projectId = project.json().id as string;
  const doc = await apiCall(app, "POST", "/api/documents", {
    session: alice,
    body: { title: "Doc Alice", projectId },
  });
  expect(doc.statusCode).toBe(201);
  return { projectId, docId: doc.json().id as string };
}

async function addMember(projectId: string, email: string, role: "read" | "write" | "manage") {
  return apiCall(app, "POST", `/api/projects/${projectId}/members`, {
    session: alice,
    body: { email, role },
  });
}

describe("partage de projets entre utilisateurs (D26)", () => {
  it("ajout d'un membre par email ; validations", async () => {
    const { projectId } = await aliceProjectWithDoc();

    const added = await addMember(projectId, "bob@test.local", "write");
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ email: "bob@test.local", role: "write" });

    // Doublon → 409 (PRIMARY KEY).
    const dup = await addMember(projectId, "bob@test.local", "read");
    expect(dup.statusCode).toBe(409);

    // Email inconnu → 404 (pas d'énumération : comme un projet absent).
    const ghost = await addMember(projectId, "ghost@test.local", "read");
    expect(ghost.statusCode).toBe(404);

    // Le propriétaire lui-même → 409.
    const owner = await addMember(projectId, "alice@test.local", "manage");
    expect(owner.statusCode).toBe(409);

    // Réservé owner|manage : Bob (write) ne peut pas ajouter.
    const notAllowed = await apiCall(app, "POST", `/api/projects/${projectId}/members`, {
      session: bob,
      body: { email: "carol@test.local", role: "read" },
    });
    expect(notAllowed.statusCode).toBe(403);
  });

  it("liste des membres + changement de rôle + retrait", async () => {
    const { projectId } = await aliceProjectWithDoc();
    await addMember(projectId, "bob@test.local", "read");

    const list = await apiCall(app, "GET", `/api/projects/${projectId}/members`, { session: alice });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(1);

    // Bob (read) ne gère pas : liste interdite (403 — il a accès).
    const bobList = await apiCall(app, "GET", `/api/projects/${projectId}/members`, { session: bob });
    expect(bobList.statusCode).toBe(403);

    // Promotion par Alice.
    const promote = await apiCall(app, "PATCH", `/api/projects/${projectId}/members/${bob.userId}`, {
      session: alice,
      body: { role: "manage" },
    });
    expect(promote.statusCode).toBe(200);
    expect(promote.json().role).toBe("manage");

    // Carol (manage) retire Bob.
    const remove = await apiCall(app, "DELETE", `/api/projects/${projectId}/members/${bob.userId}`, {
      session: alice,
    });
    expect(remove.statusCode).toBe(204);
    void promote;
  });

  it("« Partagés avec moi » : liste avec propriétaire et rôle", async () => {
    const { projectId } = await aliceProjectWithDoc();
    await addMember(projectId, "bob@test.local", "write");

    const shared = await apiCall(app, "GET", "/api/projects/shared", { session: bob });
    expect(shared.statusCode).toBe(200);
    const items = shared.json().items as Array<{ id: string; ownerPseudo: string; role: string; documentCount: number }>;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: projectId, ownerPseudo: "Alice", role: "write", documentCount: 1 });

    // Alice ne reçoit rien ; Carol non plus.
    const aliceShared = await apiCall(app, "GET", "/api/projects/shared", { session: alice });
    expect(aliceShared.json().items).toHaveLength(0);
    const carolShared = await apiCall(app, "GET", "/api/projects/shared", { session: carol });
    expect(carolShared.json().items).toHaveLength(0);
  });

  it("matrice d'accès aux documents : read / write / manage", async () => {
    const { projectId, docId } = await aliceProjectWithDoc();

    /* --- read : lecture seule --- */
    await addMember(projectId, "bob@test.local", "read");
    expect((await apiCall(app, "GET", `/api/documents/${docId}`, { session: bob })).statusCode).toBe(200);
    // Le document apparaît dans la liste de Bob (adhésion au projet).
    const bobList = await apiCall(app, "GET", "/api/documents", { session: bob });
    expect((bobList.json().items as Array<{ id: string }>).map((d) => d.id)).toContain(docId);
    // Écriture interdite (403 — il a accès au projet).
    expect((await apiCall(app, "PATCH", `/api/documents/${docId}`, { session: bob, body: { title: "Hacké" } })).statusCode).toBe(403);
    expect((await apiCall(app, "DELETE", `/api/documents/${docId}`, { session: bob })).statusCode).toBe(403);
    // Création dans le projet : rôle insuffisant.
    expect(
      (await apiCall(app, "POST", "/api/documents", { session: bob, body: { title: "New", projectId } })).statusCode,
    ).toBe(403);

    /* --- write : écriture --- */
    await apiCall(app, "PATCH", `/api/projects/${projectId}/members/${bob.userId}`, {
      session: alice,
      body: { role: "write" },
    });
    expect((await apiCall(app, "PATCH", `/api/documents/${docId}`, { session: bob, body: { title: "Édité" } })).statusCode).toBe(200);
    const created = await apiCall(app, "POST", "/api/documents", { session: bob, body: { title: "New", projectId } });
    expect(created.statusCode).toBe(201);
    // Toujours pas de gestion des membres.
    expect((await apiCall(app, "GET", `/api/projects/${projectId}/members`, { session: bob })).statusCode).toBe(403);
    // Liens de partage : réservés owner|manage.
    expect((await apiCall(app, "POST", `/api/projects/${projectId}/shares`, { session: bob, body: { role: "read" } })).statusCode).toBe(403);

    /* --- manage : gestion --- */
    await apiCall(app, "PATCH", `/api/projects/${projectId}/members/${bob.userId}`, {
      session: alice,
      body: { role: "manage" },
    });
    expect((await apiCall(app, "GET", `/api/projects/${projectId}/members`, { session: bob })).statusCode).toBe(200);
    expect((await apiCall(app, "PATCH", `/api/projects/${projectId}`, { session: bob, body: { name: "Renommé" } })).statusCode).toBe(200);
    expect((await apiCall(app, "POST", `/api/projects/${projectId}/shares`, { session: bob, body: { role: "read" } })).statusCode).toBe(201);
    // Suppression du projet : propriétaire uniquement.
    expect((await apiCall(app, "DELETE", `/api/projects/${projectId}`, { session: bob })).statusCode).toBe(403);
  });

  it("détail du projet : myRole pour le membre et le propriétaire", async () => {
    const { projectId } = await aliceProjectWithDoc();
    await addMember(projectId, "bob@test.local", "read");

    const bobView = await apiCall(app, "GET", `/api/projects/${projectId}`, { session: bob });
    expect(bobView.statusCode).toBe(200);
    expect(bobView.json()).toMatchObject({ myRole: "read", ownerPseudo: "Alice" });

    const aliceView = await apiCall(app, "GET", `/api/projects/${projectId}`, { session: alice });
    expect(aliceView.json().myRole).toBe("owner");
  });

  it("confidentialité D16 : sans accès → 404 (projet et documents)", async () => {
    const { projectId, docId } = await aliceProjectWithDoc();

    // Carol, sans adhésion : projet et document indistingposables d'absents.
    expect((await apiCall(app, "GET", `/api/projects/${projectId}`, { session: carol })).statusCode).toBe(404);
    expect((await apiCall(app, "GET", `/api/documents/${docId}`, { session: carol })).statusCode).toBe(404);
    expect((await apiCall(app, "GET", `/api/projects/${projectId}/members`, { session: carol })).statusCode).toBe(404);

    // La liste de Carol ne contient ni le projet ni le document.
    const projects = await apiCall(app, "GET", "/api/projects", { session: carol });
    expect((projects.json().items as unknown[])).toHaveLength(0);
    const docs = await apiCall(app, "GET", "/api/documents", { session: carol });
    expect((docs.json().items as unknown[])).toHaveLength(0);
  });

  it("quitter un projet : DELETE …/members/me", async () => {
    const { projectId, docId } = await aliceProjectWithDoc();
    await addMember(projectId, "bob@test.local", "write");

    // Bob quitte.
    const leave = await apiCall(app, "DELETE", `/api/projects/${projectId}/members/me`, { session: bob });
    expect(leave.statusCode).toBe(204);

    // Plus rien pour Bob.
    expect((await apiCall(app, "GET", "/api/projects/shared", { session: bob })).json().items).toHaveLength(0);
    expect((await apiCall(app, "GET", `/api/documents/${docId}`, { session: bob })).statusCode).toBe(404);

    // Non-membre → 404.
    expect((await apiCall(app, "DELETE", `/api/projects/${projectId}/members/me`, { session: carol })).statusCode).toBe(404);

    // Le propriétaire ne « quitte » pas son projet.
    const ownerLeave = await apiCall(app, "DELETE", `/api/projects/${projectId}/members/me`, { session: alice });
    expect(ownerLeave.statusCode).toBe(409);
  });

  it("transfert de propriété : l'ancien propriétaire devient membre « manage »", async () => {
    const { projectId, docId } = await aliceProjectWithDoc();
    await addMember(projectId, "bob@test.local", "write");

    // Transfert par un non-propriétaire (manage absent → write → 403).
    const notOwner = await apiCall(app, "POST", `/api/projects/${projectId}/transfer`, {
      session: bob,
      body: { userId: alice.userId },
    });
    expect(notOwner.statusCode).toBe(403);

    // Alice transfère à Bob.
    const transfer = await apiCall(app, "POST", `/api/projects/${projectId}/transfer`, {
      session: alice,
      body: { userId: bob.userId },
    });
    expect(transfer.statusCode).toBe(200);

    // Bob est propriétaire ; Alice est membre « manage ».
    const bobView = await apiCall(app, "GET", `/api/projects/${projectId}`, { session: bob });
    expect(bobView.json().myRole).toBe("owner");
    const aliceView = await apiCall(app, "GET", `/api/projects/${projectId}`, { session: alice });
    expect(aliceView.json().myRole).toBe("manage");

    // Bob peut supprimer le projet ; les adhésions cascament.
    const del = await apiCall(app, "DELETE", `/api/projects/${projectId}`, { session: bob });
    expect(del.statusCode).toBe(204);
    const members = await pool.query("SELECT count(*)::text AS n FROM project_members");
    expect(members.rows[0]!.n).toBe("0");
    expect((await apiCall(app, "GET", `/api/documents/${docId}`, { session: alice })).statusCode).toBe(404);
  });

  it("transfert vers un non-membre → 404 ; vers soi-même → 409", async () => {
    const { projectId } = await aliceProjectWithDoc();

    const ghost = await apiCall(app, "POST", `/api/projects/${projectId}/transfer`, {
      session: alice,
      body: { userId: carol.userId },
    });
    expect(ghost.statusCode).toBe(404);

    const self = await apiCall(app, "POST", `/api/projects/${projectId}/transfer`, {
      session: alice,
      body: { userId: alice.userId },
    });
    expect(self.statusCode).toBe(409);
  });

  it("suppression du compte membre : adhésion en cascade", async () => {
    const { projectId, docId } = await aliceProjectWithDoc();
    await addMember(projectId, "bob@test.local", "write");

    // Un admin supprime le compte de Bob.
    const del = await apiCall(app, "DELETE", `/api/admin/users/${bob.userId}`, { session: alice });
    expect(del.statusCode).toBe(204);

    const members = await pool.query("SELECT count(*)::text AS n FROM project_members");
    expect(members.rows[0]!.n).toBe("0");
    // Le document d'Alice subsiste (il ne dépend pas de Bob).
    expect((await apiCall(app, "GET", `/api/documents/${docId}`, { session: alice })).statusCode).toBe(200);
  });
});