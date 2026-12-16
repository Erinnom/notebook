/**
 * test/remote-images.test.ts — images distantes à l'enqueue du rendu
 * (render/remote-images.ts, décision D15).
 *
 * Un serveur node:http local (127.0.0.1) sert : un PNG, deux « fausses
 * images » (magie invalide, content-types image/png et text/html), une
 * redirection 302 et une boucle de redirections. La fixture active
 * REMOTE_IMAGE_ALLOW_HTTP / REMOTE_IMAGE_ALLOW_PRIVATE (adresse privée en
 * http) ; le rejet SSRF est vérifié par surcharge explicite + tests unitaires
 * de isPrivateAddress. Aucun worker n'est monté : les jobs sont lus via
 * `queue.getJob` (le markdown du job est ce qui part au worker).
 */

import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  apiCall,
  PNG_1X1,
  registerSession,
  startTestEnv,
  stopTestEnv,
  type Session,
  type TestEnv,
} from "./helpers.js";
import { sha256Hex } from "../src/lib/ids.js";
import {
  findRemoteImageRefs,
  isPrivateAddress,
  remoteAssetId,
  resolveRemoteImages,
} from "../src/render/remote-images.js";

interface JobData {
  markdown: string;
  sourceHash: string;
  assets: Array<{ id: string; relPath: string; mime: string; byteSize: number }>;
}

describe("images distantes au rendu", () => {
  let env: TestEnv;
  let app: TestEnv["app"];
  let alice: Session;
  let server: Server;
  let baseUrl: string;
  const hits = new Map<string, number>();

  const hit = (p: string): number => hits.get(p) ?? 0;

  beforeAll(async () => {
    env = await startTestEnv();
    app = env.app;
    alice = await registerSession(app, "remote@test.local", "remote-password-1", "Remote");
    server = createServer((req, res) => {
      const url = req.url ?? "/";
      hits.set(url, (hits.get(url) ?? 0) + 1);
      if (url === "/pixel.png") {
        res.setHeader("content-type", "image/png");
        res.end(PNG_1X1);
      } else if (url === "/fake-magic.png") {
        // content-type image/png déclaré, corps texte : magie invalide.
        res.setHeader("content-type", "image/png");
        res.end("ceci n'est pas une image");
      } else if (url === "/fake-html.png") {
        res.setHeader("content-type", "text/html");
        res.end("<html>pas une image</html>");
      } else if (url === "/redir") {
        res.writeHead(302, { location: "/pixel.png" });
        res.end();
      } else if (url === "/loop") {
        res.writeHead(302, { location: "/loop" });
        res.end();
      } else {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("introuvable");
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    await stopTestEnv(env);
  });

  async function newDoc(title: string): Promise<string> {
    const res = await apiCall(app, "POST", "/api/documents", { session: alice, body: { title } });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  /** POST render → 202 ; retourne le payload BullMQ du job (markdown du job). */
  async function enqueue(docId: string, markdown: string): Promise<{ jobId: string; data: JobData }> {
    const res = await apiCall(app, "POST", `/api/documents/${docId}/render`, {
      session: alice,
      body: { format: "html", markdown },
    });
    expect(res.statusCode).toBe(202);
    const jobId = res.json().jobId as string;
    const job = await env.deps.queue.getJob(jobId);
    expect(job).not.toBeNull();
    return { jobId, data: job!.data as unknown as JobData };
  }

  async function assetCount(docId: string): Promise<number> {
    const { rows } = await env.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM assets WHERE document_id = $1",
      [docId],
    );
    return rows[0]!.n;
  }

  /* ------------------------------------------------------------ scanner */

  it("scanner : markdown (nue, <…>, titre) + <img> ; ignore data:/asset:/relatif/http", () => {
    const md = [
      "![a](https://x.example/a.png)",
      '![b](<https://x.example/b.png> "titre")',
      "![c](https://x.example/c.png 'titre')",
      '<img src="https://x.example/d.png" width="10">',
      "<IMG SRC='https://x.example/e.png'>",
      "![f](data:image/png;base64,AAAA)",
      "![g](asset:deja)",
      "![h](./relative.png)",
      "![i](http://x.example/i.png)",
      "[lien](https://x.example/lien.png)",
    ].join("\n");

    const strict = findRemoteImageRefs(md, false);
    expect(strict.map((r) => r.url)).toEqual([
      "https://x.example/a.png",
      "https://x.example/b.png",
      "https://x.example/c.png",
      "https://x.example/d.png",
      "https://x.example/e.png",
    ]);

    const lenient = findRemoteImageRefs(md, true);
    expect(lenient.map((r) => r.url)).toContain("http://x.example/i.png");
    // Emprises exactes (la réécriture s'appuie dessus).
    for (const r of lenient) expect(md.slice(r.start, r.end)).toBe(r.url);
  });

  /* --------------------------------------------------------------- SSRF */

  it("SSRF : adresses privé/boucle/liens-local rejetées, publiques acceptées", () => {
    const privateAddrs = [
      "127.0.0.1",
      "127.5.5.5",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe80::1%eth0",
      "::ffff:127.0.0.1",
    ];
    for (const ip of privateAddrs) expect(isPrivateAddress(ip), ip).toBe(true);
    const publicAddrs = [
      "8.8.8.8",
      "1.1.1.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.1.1",
      "2606:4700::1",
      "2a00:1450::1",
    ];
    for (const ip of publicAddrs) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("URL privée rejetée sans téléchargement (surcharge allowPrivate=false)", async () => {
    const docId = await newDoc("SSRF");
    const md = `![prive](https://10.0.0.5/a.png)\n\n![boucle](https://127.0.0.1:9/b.png)\n`;
    const out = await resolveRemoteImages(env.deps, docId, md, { allowPrivate: false });
    expect(out).toBe(md); // markdown inchangé → placeholder côté worker
    expect(await assetCount(docId)).toBe(0);
  });

  /* ------------------------------------------------------- cas nominal */

  it("asset créé (base + fichier), markdown du job réécrit, manifeste complet", async () => {
    const docId = await newDoc("Images distantes");
    const md =
      `# Doc\n\n` +
      `![logo](<${baseUrl}/pixel.png> "le titre")\n\n` +
      `<img src="${baseUrl}/pixel.png" width="10">\n\n` +
      `![x](data:image/png;base64,AAAA)\n\n` +
      `![y](./relative.png)\n\n` +
      `![z](asset:deja)\n`;
    const before = hit("/pixel.png");
    const { jobId, data } = await enqueue(docId, md);

    const assetId = remoteAssetId(`${baseUrl}/pixel.png`, docId);
    // Format : uuid valide, préfixe = 12 premiers caractères de
    // sha256(`<documentId>:<url>`) (id scopé par document — clé primaire
    // globale, cf. D15).
    expect(assetId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    const prefix = sha256Hex(`${docId}:${baseUrl}/pixel.png`).slice(0, 12);
    expect(assetId.replaceAll("-", "").startsWith(prefix)).toBe(true);
    // Les DEUX références sont réécrites en asset:<id> (crochets <> conservés,
    // destination valide) ; le reste est intact.
    expect(data.markdown).toContain(`![logo](<asset:${assetId}> "le titre")`);
    expect(data.markdown).toContain(`<img src="asset:${assetId}" width="10">`);
    expect(data.markdown).not.toContain(`${baseUrl}/pixel.png`);
    expect(data.markdown).toContain("![x](data:image/png;base64,AAAA)");
    expect(data.markdown).toContain("![y](./relative.png)");
    expect(data.markdown).toContain("![z](asset:deja)");
    // sourceHash = hash du markdown fourni par le client (pas du job réécrit).
    expect(data.sourceHash).toBe(sha256Hex(md));
    // Deux références, un seul téléchargement.
    expect(hit("/pixel.png")).toBe(before + 1);

    // Ligne d'asset en base, même chemin que l'upload existant.
    const { rows } = await env.pool.query<{ storage_path: string; mime: string; byte_size: string }>(
      "SELECT storage_path, mime, byte_size::text FROM assets WHERE document_id = $1",
      [docId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.mime).toBe("image/png");
    expect(rows[0]!.byte_size).toBe(String(PNG_1X1.byteLength));
    expect(rows[0]!.storage_path).toBe(`uploads/${docId}/${assetId}.png`);
    // Fichier sous UPLOADS_DIR/<relPath> (contrat render-job §4.1).
    expect(await readFile(path.join(env.tmpRoot, "uploads", rows[0]!.storage_path.replace(/^uploads\//, "")))).toEqual(PNG_1X1);

    // Le manifeste du job contient l'asset (le worker en a besoin).
    expect(data.assets).toContainEqual({
      id: assetId,
      relPath: `${docId}/${assetId}.png`,
      mime: "image/png",
      byteSize: PNG_1X1.byteLength,
    });
    expect(jobId).toBeTruthy();
  });

  it("seconde frappe : pas de re-téléchargement (cache par id déterministe)", async () => {
    const docId = await newDoc("Cache");
    const md1 = `![l](<${baseUrl}/pixel.png>)\n`;
    await enqueue(docId, md1);
    const afterFirst = hit("/pixel.png");
    expect(afterFirst).toBeGreaterThan(0);

    // Markdown différent (nouveau job) mais même image → pas de re-fetch.
    const { data } = await enqueue(docId, `${md1}\nSuite de la frappe.\n`);
    expect(hit("/pixel.png")).toBe(afterFirst);
    const assetId = remoteAssetId(`${baseUrl}/pixel.png`, docId);
    expect(data.markdown).toContain(`asset:${assetId}`);
    expect(await assetCount(docId)).toBe(1); // une seule ligne d'asset
  });

  /* ------------------------------------------------------------ échecs */

  it("fausses images (magie invalide / content-type non image) ignorées", async () => {
    const docId = await newDoc("Fausse image");
    const md = `![f](<${baseUrl}/fake-magic.png>)\n\n![g](<${baseUrl}/fake-html.png>)\n`;
    const { data } = await enqueue(docId, md);
    expect(data.markdown).toBe(md); // inchangé → placeholder côté worker
    expect(await assetCount(docId)).toBe(0);
  });

  it("URL morte : 404 et port fermé ne cassent pas l'enqueue", async () => {
    const docId = await newDoc("URL morte");
    const md = `![morte](<${baseUrl}/missing.png>)\n\n![refusee](http://127.0.0.1:1/x.png)\n`;
    const { data } = await enqueue(docId, md); // 202, job en file
    expect(data.markdown).toBe(md);
    expect(await assetCount(docId)).toBe(0);
  });

  it("redirections : suivie (≤ 3) puis boucle abandonnée", async () => {
    const docA = await newDoc("Redirection");
    const mdA = `![r](<${baseUrl}/redir>)\n`;
    const { data } = await enqueue(docA, mdA);
    const assetId = remoteAssetId(`${baseUrl}/redir`, docA);
    expect(data.markdown).toContain(`asset:${assetId}`);
    expect(hit("/redir")).toBe(1);
    expect(await assetCount(docA)).toBe(1);

    const docB = await newDoc("Boucle");
    const mdB = `![l](<${baseUrl}/loop>)\n`;
    const before = hit("/loop");
    const { data: dB } = await enqueue(docB, mdB);
    expect(dB.markdown).toBe(mdB); // abandon après 3 redirections
    expect(hit("/loop")).toBe(before + 4); // requête initiale + 3 sauts
    expect(await assetCount(docB)).toBe(0);
  });
});