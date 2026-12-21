/**
 * test/api.test.ts — surface API complète (les 17 chemins openapi) + rendu E2E
 * réel : BullMQ Worker in-process appelant `renderJob` (worker Phase 1) avec
 * pandoc binaire + engine LaTeX podman (texlive/texlive, image locale).
 */

import { Worker } from "bullmq";
import crypto from "node:crypto";
import { Redis } from "ioredis";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "../../worker/src/env.js";
import { detectEngine, renderJob } from "../../worker/src/render.js";
import type { RenderJob, RenderResult } from "../../worker/src/types.js";
import {
  apiCall,
  multipartBody,
  PNG_1X1,
  registerSession,
  startTestEnv,
  stopTestEnv,
  truncateAll,
  until,
  type Session,
  type TestEnv,
} from "./helpers.js";

const MARKDOWN = "# Rapport de test\n\nContenu **sécurisé** pour le rendu.\n";

describe("API complète + rendu E2E", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let pool: TestEnv["pool"];
  let alice: Session;
  let worker: Worker<RenderJob, RenderResult>;
  let workerConnection: Redis;

  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
    pool = env.pool;
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");

    // Worker de rendu in-process : même file « render » que le producteur.
    workerConnection = new Redis(env.config.REDIS_URL, { maxRetriesPerRequest: null });
    const workerEnv = loadEnv({
      uploadsDir: path.join(env.tmpRoot, "uploads"),
      resultsDir: path.join(env.tmpRoot, "results"),
      tmpDir: path.join(env.tmpRoot, "jobs"),
    });
    const engine = await detectEngine(workerEnv);
    worker = new Worker<RenderJob, RenderResult>(
      "render",
      async (job) => renderJob(job.data, { env: workerEnv, engine }),
      { connection: workerConnection, concurrency: 1 },
    );
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await workerConnection.quit().catch(() => undefined);
    await env.stop();
  });

  /* ------------------------------------------------------------ health */

  it("GET /api/health → 200 {status:ok,db:ok,redis:ok,spellcheck}", async () => {
    const res = await apiCall(app, "GET", "/api/health");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", db: "ok", redis: "ok" });
    expect(res.headers["x-ratelimit-limit"]).toBeTruthy();
  });

  it("404 API au format {error:{code,message}}", async () => {
    const res = await apiCall(app, "GET", "/api/rien");
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("not_found");
  });

  /* -------------------------------------------------------- documents */

  it("documents : création, lecture, liste+recherche, patch, suppression", async () => {
    const created = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Mon doc", markdown: "# Bonjour\n" },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json().title).toBe("Mon doc");

    const got = await apiCall(app, "GET", `/api/documents/${id}`, { session: alice });
    expect(got.statusCode).toBe(200);
    expect(got.json().id).toBe(id);

    const search = await apiCall(app, "GET", "/api/documents?q=Mon", { session: alice });
    expect(search.statusCode).toBe(200);
    expect(search.json().items.map((i: { id: string }) => i.id)).toContain(id);

    const patched = await apiCall(app, "PATCH", `/api/documents/${id}`, {
      session: alice,
      body: { title: "Mon doc (v2)" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().title).toBe("Mon doc (v2)");

    const deleted = await apiCall(app, "DELETE", `/api/documents/${id}`, { session: alice });
    expect(deleted.statusCode).toBe(204);
    const afterDelete = await apiCall(app, "GET", `/api/documents/${id}`, { session: alice });
    expect(afterDelete.statusCode).toBe(404);
  });

  it("pagination par curseur (limit=2 sur 5 documents)", async () => {
    for (let i = 0; i < 5; i += 1) {
      await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: `Doc ${i}` } });
    }
    const page1 = await apiCall(app, "GET", "/api/documents?limit=2", { session: alice });
    expect(page1.statusCode).toBe(200);
    expect(page1.json().items).toHaveLength(2);
    expect(page1.json().nextCursor).toBeTruthy();

    const page2 = await apiCall(app, "GET", `/api/documents?limit=2&cursor=${encodeURIComponent(page1.json().nextCursor)}`, {
      session: alice,
    });
    expect(page2.statusCode).toBe(200);
    const ids1 = new Set(page1.json().items.map((i: { id: string }) => i.id));
    for (const item of page2.json().items) expect(ids1.has(item.id)).toBe(false);
  });

  /* ------------------------------------------------------ rendu E2E */

  async function waitForJob(docId: string, jobId: string, session: Session, timeoutMs = 45_000) {
    return until(
      async () => {
        const res = await apiCall(app, "GET", `/api/documents/${docId}/renders/${jobId}`, { session });
        return res.statusCode === 200 ? res.json() : { status: `http${res.statusCode}` };
      },
      (status) => status.status === "done" || status.status === "failed",
      timeoutMs,
    );
  }

  it("rendu HTML E2E : 202 → worker in-process → done → résultat servi", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Rendu HTML" } });
    const docId = doc.json().id as string;

    const accepted = await apiCall(app, "POST", `/api/documents/${docId}/render`, {
      session: alice,
      body: { format: "html", markdown: MARKDOWN },
    });
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json().reused).toBe(false);
    const jobId = accepted.json().jobId as string;

    const status = await waitForJob(docId, jobId, alice);
    expect(status.status).toBe("done");
    expect(status.resultUrl).toContain(`/api/documents/${docId}/renders/${jobId}/result`);

    const result = await apiCall(app, "GET", status.resultUrl, { session: alice });
    expect(result.statusCode).toBe(200);
    expect(result.headers["content-type"]).toContain("text/html");
    expect(String(result.body)).toContain("Rapport de test");
  });

  it("anti-double-rendu : même markdown+format → même jobId (reused)", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Anti-double" } });
    const docId = doc.json().id as string;

    const first = await apiCall(app, "POST", `/api/documents/${docId}/render`, {
      session: alice,
      body: { format: "html", markdown: MARKDOWN },
    });
    const second = await apiCall(app, "POST", `/api/documents/${docId}/render`, {
      session: alice,
      body: { format: "html", markdown: MARKDOWN },
    });
    expect(second.statusCode).toBe(202);
    expect(second.json().jobId).toBe(first.json().jobId);
    expect(second.json().reused).toBe(true);

    // Un markdown différent → un autre jobId.
    const other = await apiCall(app, "POST", `/api/documents/${docId}/render`, {
      session: alice,
      body: { format: "html", markdown: `${MARKDOWN}\n\nSuite.\n` },
    });
    expect(other.json().jobId).not.toBe(first.json().jobId);
  });

  it("export.pdf : 409 (lancé) puis 200 application/pdf après compilation", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", {
      session: alice,
      body: { title: "Export PDF", markdown: "# Titre PDF\n\nDu texte.\n" },
    });
    const docId = doc.json().id as string;

    // Jamais compilé → lance la compilation, 409.
    const first = await apiCall(app, "GET", `/api/documents/${docId}/export.pdf`, { session: alice });
    expect(first.statusCode).toBe(409);

    // Compilation en cours → 409 également.
    const during = await apiCall(app, "GET", `/api/documents/${docId}/export.pdf`, { session: alice });
    expect(during.statusCode).toBe(409);

    // Attente de la fin du job PDF (podman texlive : plus lent).
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM render_jobs WHERE document_id = $1 AND format = 'pdf' ORDER BY created_at LIMIT 1",
      [docId],
    );
    const jobId = rows[0]!.id;
    const status = await waitForJob(docId, jobId, alice, 120_000);
    expect(status.status).toBe("done");

    const pdf = await apiCall(app, "GET", `/api/documents/${docId}/export.pdf`, { session: alice });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(Buffer.from(pdf.rawPayload).subarray(0, 5).toString()).toBe("%PDF-");
  }, 150_000);

  it("rendu invité : /api/s/{token}/render → done, résultat via /api/s", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc partagé" } });
    const docId = doc.json().id as string;
    // Partage porté par le PROJET du document (décision D17).
    const share = await apiCall(app, "POST", `/api/projects/${doc.json().projectId}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    expect(share.statusCode).toBe(201);
    const token = share.json().token as string;

    const accepted = await apiCall(app, "POST", `/api/s/${token}/render`, {
      // `documentId` explicite (du projet partagé) — décision D17.
      body: { format: "html", markdown: MARKDOWN, pseudo: "Invité", documentId: docId },
    });
    expect(accepted.statusCode).toBe(202);
    const jobId = accepted.json().jobId as string;

    const status = await until(
      async () => {
        const res = await apiCall(app, "GET", `/api/s/${token}/renders/${jobId}`);
        return res.statusCode === 200 ? res.json() : { status: `http${res.statusCode}` };
      },
      (s) => s.status === "done" || s.status === "failed",
      45_000,
    );
    expect(status.status).toBe("done");

    const result = await apiCall(app, "GET", `/api/s/${token}/renders/${jobId}/result`);
    expect(result.statusCode).toBe(200);
    expect(String(result.body)).toContain("Rapport de test");
  });

  it("résultat : job pas encore terminé → 409 (user + guest), job inconnu → 404", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title: "Doc 409" } });
    const docId = doc.json().id as string;
    const share = await apiCall(app, "POST", `/api/projects/${doc.json().projectId}/shares`, {
      session: alice,
      body: { role: "read" },
    });
    expect(share.statusCode).toBe(201);
    const token = share.json().token as string;

    // Job inserted directly as "queued" (no worker picked it up).
    const jobId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO render_jobs (id, document_id, requested_by, format, source_hash, status)
       VALUES ($1, $2, $3, 'html', $4, 'queued')`,
      [jobId, docId, alice.userId, crypto.createHash("sha256").update("queued").digest()],
    );

    const userPending = await apiCall(app, "GET", `/api/documents/${docId}/renders/${jobId}/result`, { session: alice });
    expect(userPending.statusCode).toBe(409);
    const guestPending = await apiCall(app, "GET", `/api/s/${token}/renders/${jobId}/result`);
    expect(guestPending.statusCode).toBe(409);

    const userUnknown = await apiCall(app, "GET", `/api/documents/${docId}/renders/${crypto.randomUUID()}/result`, {
      session: alice,
    });
    expect(userUnknown.statusCode).toBe(404);
    const guestUnknown = await apiCall(app, "GET", `/api/s/${token}/renders/${crypto.randomUUID()}/result`);
    expect(guestUnknown.statusCode).toBe(404);
  });

  /* ---------------------------------------------------------- assets */

  it("assets : upload PNG → 201, magic invalide → 400, nom sanitizé", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: {} });
    const docId = doc.json().id as string;

    const mp = multipartBody([{ filename: "../../etc/pixel.png", contentType: "image/png", data: PNG_1X1 }]);
    const upload = await apiCall(app, "POST", `/api/documents/${docId}/assets`, {
      session: alice,
      body: mp.body,
      headers: { "content-type": mp.contentType },
    });
    expect(upload.statusCode).toBe(201);
    expect(upload.json().mime).toBe("image/png");
    expect(upload.json().url).toBe(`/api/assets/${upload.json().id}`);
    // Nom d'origine sanitizé (pas de séparation de chemin).
    expect(upload.json().filename).not.toContain("/");

    const bad = multipartBody([{ filename: "faux.png", contentType: "image/png", data: Buffer.from("ceci n'est pas un PNG") }]);
    const badRes = await apiCall(app, "POST", `/api/documents/${docId}/assets`, {
      session: alice,
      body: bad.body,
      headers: { "content-type": bad.contentType },
    });
    expect([400, 415]).toContain(badRes.statusCode);

    const empty = multipartBody([{ filename: "vide.png", contentType: "image/png", data: Buffer.alloc(0) }]);
    const emptyRes = await apiCall(app, "POST", `/api/documents/${docId}/assets`, {
      session: alice,
      body: empty.body,
      headers: { "content-type": empty.contentType },
    });
    expect(emptyRes.statusCode).toBe(400);
  });

  it("assets : > 5 MiB → 413", async () => {
    const doc = await apiCall(app, "POST", "/api/documents", { session: alice, body: {} });
    const docId = doc.json().id as string;
    const big = Buffer.concat([PNG_1X1, Buffer.alloc(5 * 1024 * 1024)]);
    const mp = multipartBody([{ filename: "gros.png", contentType: "image/png", data: big }]);
    const res = await apiCall(app, "POST", `/api/documents/${docId}/assets`, {
      session: alice,
      body: mp.body,
      headers: { "content-type": mp.contentType },
    });
    expect(res.statusCode).toBe(413);
  });

  /* ------------------------------------------------------- non-régression */

  it("nettoyage inter-tests", async () => {
    await truncateAll(pool);
    alice = await registerSession(app, "alice@test.local", "alice-password-1", "Alice");
    expect(true).toBe(true);
  });
});