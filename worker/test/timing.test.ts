/**
 * timing.test.ts — mesures contre les cibles du contrat (§7) :
 *   HTML : < 300 ms (pandoc seul, filtres inclus)
 *   PDF  : < 5 s pour 10 pages (pandoc + xelatex, toutes passes)
 *
 * Méthode : médiane de N runs (comme le CLI Phase 1), engine podman
 * réutilisé entre les runs, volume fontconfig persistant déjà chaud.
 * Le benchmark PDF est mesuré une fois par processus de test ; la
 * première run à froid (construction du cache fontconfig) est exclue
 * de la médiane mais rapportée.
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

import { DEFAULT_LIMITS, validateRenderResult, type RenderJob } from "../src/types.js";
import { renderJob, sha256Hex, detectEngine, type LatexEngine } from "../src/render.js";
import { loadEnv, workerRoot } from "../src/env.js";

function findBin(name: string): string | null {
  try {
    return execFileSync("which", [name], { encoding: "utf8" }).trim() || null;
  } catch {
    const candidate = path.join(process.env["HOME"] ?? "", ".local", "bin", name);
    return fs.existsSync(candidate) ? candidate : null;
  }
}

const pandocBin = findBin("pandoc");
const podmanBin = findBin("podman");
const runnable = pandocBin !== null && podmanBin !== null ? describe : describe.skip;

const referenceMd = fs.readFileSync(path.join(workerRoot, "fixtures", "reference.md"), "utf8");
const benchmarkMd = fs.readFileSync(path.join(workerRoot, "fixtures", "benchmark-10p.md"), "utf8");

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : ((s[mid - 1]! + s[mid]!) / 2);
}

function testEnv(name: string) {
  const dir = path.join(workerRoot, ".tmp", `timing-${name}`);
  fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
  fs.mkdirSync(path.join(dir, "results"), { recursive: true });
  fs.mkdirSync(path.join(dir, "jobs"), { recursive: true });
  return {
    dir,
    env: loadEnv({
      uploadsDir: path.join(dir, "uploads"),
      resultsDir: path.join(dir, "results"),
      tmpDir: path.join(dir, "jobs"),
      pandocBin: pandocBin ?? undefined,
    }),
  };
}

function makeJob(format: "html" | "pdf", markdown: string): RenderJob {
  return {
    jobId: crypto.randomUUID(),
    documentId: crypto.randomUUID(),
    format,
    markdown,
    sourceHash: sha256Hex(markdown),
    assets: [],
    requestedBy: null,
    limits: { ...DEFAULT_LIMITS },
  };
}

runnable("cible HTML < 300 ms (reference.md, médiane de 3)", () => {
  it("median(pandoc) et median(total) sous la cible", async () => {
    const { env } = testEnv("html");
    const totals: number[] = [];
    const pandocs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const job = makeJob("html", referenceMd);
      const res = await renderJob(job, { env });
      expect(res.status).toBe("done");
      totals.push(res.timingsMs.total);
      pandocs.push(res.timingsMs.pandoc);
    }
    const medTotal = median(totals);
    const medPandoc = median(pandocs);
    console.log(`[timing html] pandoc runs=${pandocs.map((x) => x.toFixed(0)).join(",")} médiane=${medPandoc.toFixed(0)} ms ; total médiane=${medTotal.toFixed(0)} ms`);
    expect(medPandoc).toBeLessThan(300);
    expect(medTotal).toBeLessThan(300);
  }, 120_000);
});

runnable("piège d'alias de langages : bloc ```js/```py sous la cible HTML (codealias.lua)", () => {
  it("pandoc médian < 300 ms malgré les aliases courts", async () => {
    const { env } = testEnv("html-alias");
    const md = [
      "# Piège d'alias",
      "",
      "```js",
      "const valeur = 4 * 42;",
      "```",
      "",
      "```py",
      "def f():",
      "    return 1",
      "```",
      "",
      "```sh",
      "echo ok",
      "```",
      "",
    ].join("\n");
    const totals: number[] = [];
    for (let i = 0; i < 3; i++) {
      const job = makeJob("html", md);
      const res = await renderJob(job, { env });
      expect(res.status).toBe("done");
      totals.push(res.timingsMs.total);
    }
    const medTotal = median(totals);
    console.log(`[timing alias] runs=${totals.map((x) => x.toFixed(0)).join(",")} médiane=${medTotal.toFixed(0)} ms`);
    // Sans codealias.lua : ~460 ms (alias js/py/sh). Avec : < 150 ms (marge ×2).
    expect(medTotal).toBeLessThan(150);
  }, 120_000);
});

runnable("cible PDF < 5 s pour 10 pages (benchmark-10p.md)", () => {
  let engine: LatexEngine;
  beforeAll(async () => {
    const { env } = testEnv("pdf");
    engine = await detectEngine(env);
    // run d'échauffement : charge le volume fontconfig (coût unique ~4 s)
    const warm = makeJob("pdf", "# échauffement\n\ncourt.\n");
    const warmRes = await renderJob(warm, { env, engine });
    expect(warmRes.status).toBe("done");
  }, 120_000);

  it("median(total) sous 5 s sur 2 runs", async () => {
    const { env } = testEnv("pdf");
    const totals: number[] = [];
    const latexes: number[] = [];
    let pageCount = 0;
    for (let i = 0; i < 2; i++) {
      const job = makeJob("pdf", benchmarkMd);
      const res = await renderJob(job, { env, engine });
      expect(res.status).toBe("done");
      expect(res.error).toBeNull();
      expect(validateRenderResult(res).ok).toBe(true);
      totals.push(res.timingsMs.total);
      latexes.push(res.timingsMs.latex);
      pageCount = res.pageCount ?? pageCount;
    }
    const medTotal = median(totals);
    const medLatex = median(latexes);
    console.log(`[timing pdf ] pages=${pageCount} latex runs=${latexes.map((x) => x.toFixed(0)).join(",")} médiane=${medLatex.toFixed(0)} ms ; total médiane=${medTotal.toFixed(0)} ms`);
    expect(pageCount).toBe(10);
    expect(medLatex).toBeLessThan(5000);
    expect(medTotal).toBeLessThan(5000);
  }, 180_000);
});