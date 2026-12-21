/**
 * test/projects.test.ts — couche projets (décision D16) :
 *  - projet par défaut « Mes documents » créé à la demande (compte neuf) ;
 *  - CRUD projets (création, renommage, validations) ;
 *  - documents rattachés à la création (projet explicite OU défaut) ;
 *  - déplacement d'un document (PATCH projectId) + filtre de liste ;
 *  - suppression d'un projet : CASCade (documents y compris corbeille,
 *    assets, partages supprimés — décision utilisateur 2026-12-18),
 *    « Mes documents » recréé à la demande si dernier projet ;
 *  - backfill de la migration 002 (comptes/documents existants).
 *
 * Conteneurs réels (nb-pg / nb-redis) via la fixture partagée.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import path from "node:path";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { runMigrations } from "../src/db/migrate.js";
import {
  apiCall,
  MIGRATIONS_DIR,
  registerSession,
  startTestEnv,
  stopTestEnv,
  truncateAll,
  type Session,
  type TestEnv,
} from "./helpers.js";

interface ProjectJson {
  id: string;
  name: string;
  createdAt?: string;
  updatedAt: string;
  documentCount?: number;
}

describe("couche projets", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let pool: TestEnv["pool"];
  let alice: Session;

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
  });

  /** Liste des projets de la session (200 attendu — sinon échec explicite). */
  async function listProjects(session: Session): Promise<ProjectJson[]> {
    const res = await apiCall(app, "GET", "/api/projects", { session });
    expect(res.statusCode).toBe(200);
    return res.json().items as ProjectJson[];
  }

  /** Crée un projet et retourne son id. */
  async function createProject(session: Session, name: string): Promise<string> {
    const res = await apiCall(app, "POST", "/api/projects", { session, body: { name } });
    expect(res.statusCode).toBe(201);
    return (res.json() as ProjectJson).id;
  }

  /* ------------------------------------------------- compte neuf / défaut */

  it("compte neuf : liste vide ; « Mes documents » seulement à la demande", async () => {
    // Démarrage à vide (exigence utilisateur 2026-12-21) : aucun projet
    // pré-créé — le GET ne déclenche plus de création.
    const items = await listProjects(alice);
    expect(items).toHaveLength(0);
    const again = await listProjects(alice);
    expect(again).toHaveLength(0);

    // Un autre compte neuf démarre également à vide.
    const bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
    expect(await listProjects(bob)).toHaveLength(0);

    // « Mes documents » n'apparaît QUE via la création d'un document sans
    // projectId (ensureDefaultProject) — et reste propre à chaque compte.
    const doc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Premier document" },
    });
    expect(doc.statusCode).toBe(201);
    const after = await listProjects(alice);
    expect(after.map((p) => p.name)).toEqual(["Mes documents"]);
    expect(after[0]!.documentCount).toBe(1);
    expect(typeof after[0]!.updatedAt).toBe("string");
    expect(await listProjects(bob)).toHaveLength(0);
  });

  it("création + renommage de projets ; validations du nom", async () => {
    const alpha = await createProject(alice, "Alpha");
    expect(alpha).toBeTruthy();

    const items = await listProjects(alice);
    expect(items.map((p) => p.name).sort()).toEqual(["Alpha"]);

    const renamed = await apiCall(app, "PATCH", `/api/projects/${alpha}`, {
      session: alice,
      body: { name: "Alpha bis" },
    });
    expect(renamed.statusCode).toBe(200);
    expect((renamed.json() as ProjectJson).name).toBe("Alpha bis");

    // Tri : modification décroissante — le projet vient d'être renommé
    // (updated_at frais) et passe premier.
    const after = await listProjects(alice);
    expect(after[0]!.name).toBe("Alpha bis");

    // Nom vide / trop long → 400.
    const empty = await apiCall(app, "POST", "/api/projects", { session: alice, body: { name: "   " } });
    expect(empty.statusCode).toBe(400);
    const long = await apiCall(app, "POST", "/api/projects", {
      session: alice,
      body: { name: "x".repeat(81) },
    });
    expect(long.statusCode).toBe(400);

    // Projet d'autrui : 404 (indistinguable d'un inexistant).
    const bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
    const foreign = await apiCall(app, "PATCH", `/api/projects/${alpha}`, {
      session: bob,
      body: { name: "Pilfé" },
    });
    expect(foreign.statusCode).toBe(404);
    const foreignDelete = await apiCall(app, "DELETE", `/api/projects/${alpha}`, { session: bob });
    expect(foreignDelete.statusCode).toBe(404);
  });

  /* --------------------------------------------- documents et projets */

  it("création d'un document : projet explicite ou défaut ; filtre de liste", async () => {
    const alpha = await createProject(alice, "Alpha");

    // Projet explicite.
    const inAlpha = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Dans Alpha", projectId: alpha },
    });
    expect(inAlpha.statusCode).toBe(201);
    expect((inAlpha.json() as { projectId: string }).projectId).toBe(alpha);

    // Sans projectId → projet par défaut : le PLUS ANCIEN (Alpha ici).
    // « Mes documents » n'est créé que si l'utilisateur n'a AUCUN projet
    // (cas du compte neuf, couvert plus haut).
    const defaultDoc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Par défaut" },
    });
    expect(defaultDoc.statusCode).toBe(201);
    expect((defaultDoc.json() as { projectId: string }).projectId).toBe(alpha);

    // Projet d'autrui → 404 (pas de rattachement possible hors compte).
    const bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
    expect(await listProjects(bob)).toHaveLength(0);
    const foreign = await apiCall(app, "POST", "/api/documents", {
      session: bob,
      body: { title: "Chez Alice ?", projectId: alpha },
    });
    expect(foreign.statusCode).toBe(404);

    // Filtre ?projectId= : uniquement les documents du projet.
    const filtered = await apiCall(app, "GET", `/api/documents?projectId=${alpha}`, { session: alice });
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().items).toHaveLength(2);
    expect(filtered.json().items.map((i: { title: string }) => i.title).sort()).toEqual(
      ["Dans Alpha", "Par défaut"],
    );

    // Comptes de documents par projet (GET /api/projects).
    const counts = new Map((await listProjects(alice)).map((p) => [p.id, p.documentCount]));
    expect(counts.get(alpha)).toBe(2);
  });

  it("déplacement d'un document (PATCH projectId)", async () => {
    await listProjects(alice);
    const alpha = await createProject(alice, "Alpha");
    const beta = await createProject(alice, "Beta");

    const created = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Nomade", projectId: alpha },
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { id: string }).id;

    // Déplacement vers Beta.
    const moved = await apiCall(app, "PATCH", `/api/documents/${id}`, {
      session: alice,
      body: { projectId: beta },
    });
    expect(moved.statusCode).toBe(200);
    expect((moved.json() as { projectId: string }).projectId).toBe(beta);

    // Les listes par projet suivent le déplacement.
    const inBeta = await apiCall(app, "GET", `/api/documents?projectId=${beta}`, { session: alice });
    expect(inBeta.json().items.map((i: { id: string }) => i.id)).toContain(id);
    const inAlpha = await apiCall(app, "GET", `/api/documents?projectId=${alpha}`, { session: alice });
    expect(inAlpha.json().items).toHaveLength(0);

    // Renommage ET déplacement combinés.
    const both = await apiCall(app, "PATCH", `/api/documents/${id}`, {
      session: alice,
      body: { title: "Nomade bis", projectId: alpha },
    });
    expect(both.statusCode).toBe(200);
    expect((both.json() as { title: string }).title).toBe("Nomade bis");
    expect((both.json() as { projectId: string }).projectId).toBe(alpha);

    // Projet d'autrui → 404 ; corps vide → 400.
    const bob = await registerSession(app, "bob@test.local", "bob-password-12", "Bob");
    const bobProject = await createProject(bob, "Chez Bob");
    const foreignMove = await apiCall(app, "PATCH", `/api/documents/${id}`, {
      session: alice,
      body: { projectId: bobProject },
    });
    expect(foreignMove.statusCode).toBe(404);
    const emptyPatch = await apiCall(app, "PATCH", `/api/documents/${id}`, {
      session: alice,
      body: {},
    });
    expect(emptyPatch.statusCode).toBe(400);
  });

  /* ------------------------------------------------- suppression projet */

  it("suppression d'un projet : cascade — documents, assets et partages supprimés", async () => {
    // « Mes documents » à la demande (document sans projectId) : le compte
    // démarre à vide, le projet par défaut n'est pas pré-créé.
    const defaultDoc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc par défaut" },
    });
    expect(defaultDoc.statusCode).toBe(201);
    const mesDocs = (await listProjects(alice))[0]!; // le plus ancien
    const alpha = await createProject(alice, "Alpha");
    const beta = await createProject(alice, "Beta");

    const docAlpha = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc Alpha", projectId: alpha },
    });
    const docBeta = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Doc Beta", projectId: beta },
    });
    expect(docAlpha.statusCode).toBe(201);
    expect(docBeta.statusCode).toBe(201);
    const alphaDocId = (docAlpha.json() as { id: string }).id;
    const betaDocId = (docBeta.json() as { id: string }).id;

    // Un asset sur Doc Alpha (ligne DB + fichier sous UPLOADS_DIR/<doc>/) :
    // la cascade doit emporter les deux.
    const assetId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO assets (id, document_id, filename, mime, byte_size, sha256, storage_path)
       VALUES ($1, $2, 'a.png', 'image/png', 3, decode('010203', 'hex'), $3)`,
      [assetId, alphaDocId, `uploads/${alphaDocId}/${assetId}.png`],
    );
    const assetDir = path.join(env.config.UPLOADS_DIR, alphaDocId);
    await mkdir(assetDir, { recursive: true });
    await writeFile(path.join(assetDir, `${assetId}.png`), Buffer.from([1, 2, 3]));

    // Un partage par projet (D17 : le partage porte sur le projet).
    const shareAlpha = await apiCall(app, "POST", `/api/projects/${alpha}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    expect(shareAlpha.statusCode).toBe(201);
    const shareBeta = await apiCall(app, "POST", `/api/projects/${beta}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    expect(shareBeta.statusCode).toBe(201);

    // Suppression d'Alpha → son contenu disparaît ; Beta est intact.
    const deleted = await apiCall(app, "DELETE", `/api/projects/${alpha}`, { session: alice });
    expect(deleted.statusCode).toBe(204);

    // Doc Alpha : PLUS du tout (ni réaffecté, ni en corbeille).
    const gone = await apiCall(app, "GET", `/api/documents/${alphaDocId}`, { session: alice });
    expect(gone.statusCode).toBe(404);
    // Doc Beta : intact.
    const kept = await apiCall(app, "GET", `/api/documents/${betaDocId}`, { session: alice });
    expect(kept.statusCode).toBe(200);

    // Asset : ligne DB supprimée (cascade depuis documents) ET dossier
    // d'images purgé du système de fichiers par la route.
    const assetRows = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM assets WHERE document_id = $1",
      [alphaDocId],
    );
    expect(assetRows.rows[0]!.n).toBe("0");
    await expect(stat(assetDir)).rejects.toMatchObject({ code: "ENOENT" });

    // Partages : celui d'Alpha disparaît avec le projet, celui de Beta reste.
    const sharesAlpha = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM shares WHERE project_id = $1",
      [alpha],
    );
    expect(sharesAlpha.rows[0]!.n).toBe("0");
    const sharesBeta = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM shares WHERE project_id = $1",
      [beta],
    );
    expect(sharesBeta.rows[0]!.n).toBe("1");

    // Projets restants : Beta (1 document) et « Mes documents » (0).
    const remaining = await listProjects(alice);
    expect(remaining.map((p) => p.name).sort()).toEqual(["Beta", "Mes documents"]);
    const betaAfter = remaining.find((p) => p.id === beta)!;
    expect(betaAfter.documentCount).toBe(1);

    // Suppression des DEUX derniers projets → plus aucun projet ; le GET
    // suivant renvoie une liste vide (le recréât « à la demande » n'a lieu
    // que via la création d'un document sans projectId).
    await apiCall(app, "DELETE", `/api/projects/${mesDocs.id}`, { session: alice });
    const lastDeleted = await apiCall(app, "DELETE", `/api/projects/${beta}`, { session: alice });
    expect(lastDeleted.statusCode).toBe(204);

    const afterAll = await listProjects(alice);
    expect(afterAll).toHaveLength(0);

    // Suppression d'un projet déjà supprimé → 404.
    const twice = await apiCall(app, "DELETE", `/api/projects/${alpha}`, { session: alice });
    expect(twice.statusCode).toBe(404);
  });

  /* ---------------------------------------------------- backfill 002 */

  it("backfill : comptes et documents existants rejoignent « Mes documents »", async () => {
    // État « pré-projets » : un utilisateur et ses documents SANS projet,
    // insérés directement en SQL (comme avant la migration 002).
    await truncateAll(pool);
    const { rows: userRows } = await pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash, pseudo) VALUES ($1, $2, $3) RETURNING id",
      ["legacy@test.local", "hash-argon2id", "Legacy"],
    );
    const legacyUser = userRows[0]!.id;
    for (const title of ["Vieux doc 1", "Vieux doc 2"]) {
      await pool.query(
        "INSERT INTO documents (owner_id, title, project_id) VALUES ($1, $2, NULL)",
        [legacyUser, title],
      );
    }

    // Rejeu de la migration 002 (retirée du journal des versions) : les
    // gardes SQL la rendent rejouable — c'est le scénario du déploiement
    // sur une base existante.
    await pool.query("DELETE FROM schema_migrations WHERE version = $1", ["002_projects"]);
    const applied = await runMigrations(pool, MIGRATIONS_DIR);
    expect(applied).toContain("002_projects");

    const { rows: projects } = await pool.query<{ id: string; name: string }>(
      "SELECT id, name FROM projects WHERE owner_id = $1",
      [legacyUser],
    );
    expect(projects).toHaveLength(1);
    expect(projects[0]!.name).toBe("Mes documents");

    const { rows: docs } = await pool.query<{ project_id: string }>(
      "SELECT project_id FROM documents WHERE owner_id = $1",
      [legacyUser],
    );
    expect(docs).toHaveLength(2);
    for (const doc of docs) expect(doc.project_id).toBe(projects[0]!.id);

    // Idempotence : un second passage ne rejoue rien (journal déjà à jour).
    const again = await runMigrations(pool, MIGRATIONS_DIR);
    expect(again).not.toContain("002_projects");
    const { rows: projectsAfter } = await pool.query<{ id: string }>(
      "SELECT id FROM projects WHERE owner_id = $1",
      [legacyUser],
    );
    expect(projectsAfter).toHaveLength(1); // pas de doublon.
  });

  /* ---------------------------------------------------- backfill 003 */

  it("migration 003 : rétro-migration des partages + déduplication par projet", async () => {
    await truncateAll(pool);

    // État « pré-D17 » : un utilisateur, deux projets, des documents et des
    // partages portés par DES DOCUMENTS (colonne document_id restaurée à la
    // main — le schéma courant n'a plus que project_id).
    const { rows: userRows } = await pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash, pseudo) VALUES ($1, $2, $3) RETURNING id",
      ["legacy-share@test.local", "hash-argon2id", "Legacy Share"],
    );
    const userId = userRows[0]!.id;
    const { rows: projs } = await pool.query<{ id: string }>(
      `INSERT INTO projects (owner_id, name, created_at) VALUES
         ($1, 'Ancien', now() - interval '2 hours'),
         ($1, 'Récent', now() - interval '1 hour')
       RETURNING id`,
      [userId],
    );
    const [p1, p2] = projs.map((p) => p.id);

    const { rows: docs } = await pool.query<{ id: string; project_id: string | null }>(
      `INSERT INTO documents (owner_id, title, project_id) VALUES
         ($1, 'Doc A', $2),
         ($1, 'Doc B', $2),
         ($1, 'Doc C', NULL)`,
      [userId, p1],
    );
    const [dA, dB, dC] = docs.map((d) => d.id);

    await pool.query("ALTER TABLE shares ALTER COLUMN project_id DROP NOT NULL");
    await pool.query(
      "ALTER TABLE shares ADD COLUMN document_id uuid REFERENCES documents(id) ON DELETE CASCADE",
    );
    // Trois partages « par document » : deux sur le projet P1 (via dA et dB)
    // et un sur un document SANS projet (dC → repli sur le projet le plus
    // ancien, P1).
    const { rows: shares } = await pool.query<{ id: string; created_at: Date }>(
      `INSERT INTO shares (document_id, created_by, token_hash, role, created_at) VALUES
         ($1, $2, $3, 'read', now() - interval '30 minutes'),
         ($1, $2, $4, 'write', now() - interval '10 minutes'),
         ($5, $2, $6, 'read', now() - interval '20 minutes')
       RETURNING id, created_at`,
      [
        dA, userId, crypto.randomBytes(32), crypto.randomBytes(32),
        dC, crypto.randomBytes(32),
      ],
    );
    // Le plus récent par date de création explicite (ordre garanti).
    const newestOnP1 = [...shares]
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
      .at(-1)!.id; // créé il y a 10 minutes (doc dB).

    // Rejeu de la migration 003 (journal retiré) : rétro-migration puis
    // déduplication — il ne reste QUE le partage le plus récent par projet.
    await pool.query("DELETE FROM schema_migrations WHERE version = $1", ["003_share_project"]);
    const applied = await runMigrations(pool, MIGRATIONS_DIR);
    expect(applied).toContain("003_share_project");

    const { rows: remaining } = await pool.query<{ id: string; project_id: string }>(
      "SELECT id, project_id FROM shares",
    );
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(newestOnP1);
    expect(remaining[0]!.project_id).toBe(p1); // rétro-migré (dC sans projet).
    void p2; // aucun partage sur le projet récent.

    // Le schéma a basculé : plus de document_id, project_id NOT NULL.
    const { rows: cols } = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'shares' AND column_name IN ('document_id', 'project_id')`,
    );
    expect(cols.map((c) => c.column_name)).toEqual(["project_id"]);
    expect(cols[0]!.is_nullable).toBe("NO");

    // Idempotence : un second passage ne rejoue rien.
    const again = await runMigrations(pool, MIGRATIONS_DIR);
    expect(again).not.toContain("003_share_project");
  });
});