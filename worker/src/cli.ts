/**
 * cli.ts — CLI de la Phase 1 (contrat render-job.md §7) :
 *
 *   tsx src/cli.ts <fichier.md> --format html|pdf [--out <dir>] [--runs N] [--keep-tmp]
 *
 * Rejoue EXACTEMENT le pipeline de la future tâche BullMQ (render.ts),
 * écrit le résultat dans RESULTS_DIR (ou --out), et imprime un tableau de
 * mesures comparé aux cibles (HTML < 300 ms ; PDF < 5 s / 10 pages).
 *
 * Convention assets (dev) : les `asset:<id>` référencés sont cherchés
 * dans <dossier-du-markdown>/assets/<id>.* — c'est le serveur qui
 * fournira le manifeste en production.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { loadEnv } from "./env.js";
import { detectEngine, renderJob, sha256Hex } from "./render.js";
import { DEFAULT_LIMITS, validateRenderJob, type AssetManifestEntry, type RenderJob } from "./types.js";

const USAGE = `Usage : tsx src/cli.ts <fichier.md> --format html|pdf [options]

Options :
  --format html|pdf   cible de rendu (obligatoire)
  --out <dir>         répertoire de sortie (défaut : RESULTS_DIR, worker/.tmp/results)
  --runs <n>          nombre de rendus pour les mesures (défaut : 1)
  --keep-tmp          conserve TMP_DIR/<jobId> (debug)
`;

interface CliArgs {
  file: string;
  format: "html" | "pdf";
  out: string | null;
  runs: number;
  keepTmp: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs | null {
  let file: string | null = null;
  let format: "html" | "pdf" | null = null;
  let out: string | null = null;
  let runs = 1;
  let keepTmp = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    if (a === "--format" || a === "-f") {
      const v = argv[++i];
      if (v !== "html" && v !== "pdf") {
        process.stderr.write(`--format attend « html » ou « pdf » (reçu : ${v ?? "?"})\n`);
        return null;
      }
      format = v;
    } else if (a === "--out" || a === "-o") {
      out = argv[++i] ?? null;
      if (out === null) {
        process.stderr.write("--out attend un répertoire\n");
        return null;
      }
    } else if (a === "--runs" || a === "-n") {
      const v = Number.parseInt(argv[++i] ?? "", 10);
      if (!Number.isInteger(v) || v < 1 || v > 100) {
        process.stderr.write("--runs attend un entier 1..100\n");
        return null;
      }
      runs = v;
    } else if (a === "--keep-tmp") {
      keepTmp = true;
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (a.startsWith("-")) {
      process.stderr.write(`Option inconnue : ${a}\n\n${USAGE}`);
      return null;
    } else if (file === null) {
      file = a;
    } else {
      process.stderr.write(`Argument inattendu : ${a}\n\n${USAGE}`);
      return null;
    }
  }
  if (file === null || format === null) {
    process.stderr.write(USAGE);
    return null;
  }
  return { file, format, out, runs, keepTmp };
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

function mimeFromExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? "application/octet-stream";
}

/** uuid déterministe à partir d'un hash hex (documentId du CLI). */
function uuidFromHash(hex: string): string {
  const h = hex.slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

async function buildJob(file: string, format: "html" | "pdf"): Promise<RenderJob> {
  const abs = path.resolve(file);
  const markdown = await fs.readFile(abs, "utf8");
  const mdDir = path.dirname(abs);

  const ids: string[] = [];
  const re = /asset:([A-Za-z0-9._-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const id = m[1];
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }

  const assets: AssetManifestEntry[] = [];
  let dirEntries: string[] = [];
  try {
    dirEntries = await fs.readdir(path.join(mdDir, "assets"));
  } catch {
    /* pas de dossier assets : tous les asset: seront des placeholders */
  }
  for (const id of ids) {
    const found = dirEntries.find((n) => n === id || n.startsWith(`${id}.`));
    if (found === undefined) continue;
    const st = await fs.stat(path.join(mdDir, "assets", found));
    assets.push({
      id,
      relPath: `assets/${found}`,
      mime: mimeFromExt(path.extname(found)),
      byteSize: st.size,
    });
  }

  const job: RenderJob = {
    jobId: randomUUID(),
    documentId: uuidFromHash(sha256Hex(abs)),
    format,
    priority: format === "html" ? 1 : 2,
    markdown,
    sourceHash: sha256Hex(markdown),
    assets,
    requestedBy: null,
    limits: DEFAULT_LIMITS,
    createdAt: new Date().toISOString(),
  };
  const v = validateRenderJob(job);
  if (!v.ok) throw new Error(`payload invalide : ${v.reason}`);
  return job;
}

/* ------------------------------------------------------------------ */
/* Mesures                                                             */
/* ------------------------------------------------------------------ */

function fmtMs(x: number): string {
  return x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`;
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function best(values: readonly number[]): number {
  return Math.min(...values);
}

function cell(s: string, w: number): string {
  return s.length >= w ? s : s + " ".repeat(w - s.length);
}

function verdictLine(label: string, valueMs: number, targetMs: number): string {
  const ok = valueMs < targetMs;
  return `${cell(label, 34)} ${cell(fmtMs(valueMs), 10)} < ${fmtMs(targetMs)}  ${ok ? "OK" : "ECAR"}`;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args === null) return 2;

  let job: RenderJob;
  try {
    job = await buildJob(args.file, args.format);
  } catch (err) {
    process.stderr.write(`Lecture impossible : ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const env = loadEnv(args.out !== null ? { resultsDir: args.out } : {});
  let engine;
  try {
    engine = await detectEngine(env);
  } catch (err) {
    process.stderr.write(`Engine LaTeX : ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  process.stdout.write(
    `Rendu CLI Phase 1 — ${args.file} (${job.assets.length} asset(s), ${Buffer.byteLength(job.markdown)} o)\n` +
      `engine : ${engine.kind} — results : ${env.resultsDir}\n\n`,
  );

  interface RunRow {
    n: number;
    prepare: number;
    pandoc: number;
    latex: number;
    total: number;
    metric: number;
    status: string;
  }
  const rows: RunRow[] = [];
  let lastResultPath: string | null = null;
  let lastOutputBytes = 0;
  let lastPageCount: number | null = null;

  for (let i = 1; i <= args.runs; i++) {
    const res = await renderJob(job, { env, engine, keepTmp: args.keepTmp });
    if (res.status === "done") {
      lastResultPath = res.resultPath;
      lastOutputBytes = res.outputBytes ?? 0;
      lastPageCount = res.pageCount;
    }
    rows.push({
      n: i,
      prepare: res.timingsMs.prepare,
      pandoc: res.timingsMs.pandoc,
      latex: res.timingsMs.latex,
      total: res.timingsMs.total,
      // métrique comparée aux cibles :
      //  HTML : pandoc+filtres (cible 300 ms, contrat §7)
      //  PDF  : pandoc+xelatex (cible 5 s / 10 pages)
      metric: args.format === "html" ? res.timingsMs.pandoc : res.timingsMs.pandoc + res.timingsMs.latex,
      status: res.status === "done" ? "ok" : `failed (${res.errorKind ?? "?"}) : ${res.error ?? ""}`,
    });
    process.stdout.write(
      `run ${cell(String(i), 3)} ${cell(fmtMs(res.timingsMs.prepare), 9)} ${cell(fmtMs(res.timingsMs.pandoc), 9)} ${cell(fmtMs(res.timingsMs.latex), 9)} ${cell(fmtMs(res.timingsMs.total), 9)} ${res.status}\n`,
    );
  }

  process.stdout.write("\n");
  process.stdout.write(`run   prepare   pandoc    latex     total     statut\n`);
  for (const r of rows) {
    process.stdout.write(
      `${cell(String(r.n), 5)} ${cell(fmtMs(r.prepare), 9)} ${cell(fmtMs(r.pandoc), 9)} ${cell(fmtMs(r.latex), 9)} ${cell(fmtMs(r.total), 9)} ${r.status}\n`,
    );
  }

  if (rows.length > 1) {
    const prep = median(rows.map((r) => r.prepare));
    const pand = median(rows.map((r) => r.pandoc));
    const latex = median(rows.map((r) => r.latex));
    const total = median(rows.map((r) => r.total));
    const metric = median(rows.map((r) => r.metric));
    process.stdout.write("\n");
    process.stdout.write(
      `médiane (${rows.length} runs) : prepare ${fmtMs(prep)}, pandoc ${fmtMs(pand)}, latex ${fmtMs(latex)}, total ${fmtMs(total)}\n`,
    );
    process.stdout.write(
      `meilleure métrique : ${fmtMs(best(rows.map((r) => r.metric)))} — première run (à froid) : ${fmtMs(rows[0]?.metric ?? 0)}\n`,
    );
    const target = args.format === "html" ? 300 : 5_000;
    process.stdout.write("\n");
    process.stdout.write(verdictLine(`médiane ${args.format.toUpperCase()} vs cible`, metric, target));
    process.stdout.write(
      `\nrésultat : ${lastResultPath ?? "—"}${lastResultPath !== null ? ` (${lastOutputBytes} o${lastPageCount !== null ? `, ${lastPageCount} page(s)` : ""})` : ""}\n`,
    );
    const allOk = rows.every((r) => r.status === "ok");
    return allOk && metric < target ? 0 : 1;
  }

  const r0 = rows[0];
  if (r0 === undefined) return 1;
  const target = args.format === "html" ? 300 : 5_000;
  process.stdout.write("\n");
  process.stdout.write(verdictLine(`métrique ${args.format.toUpperCase()} vs cible`, r0.metric, target));
  process.stdout.write(
    `\nrésultat : ${lastResultPath ?? "—"}${lastResultPath !== null ? ` (${lastOutputBytes} o${lastPageCount !== null ? `, ${lastPageCount} page(s)` : ""})` : ""}\n`,
  );
  return r0.status === "ok" && r0.metric < target ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`Erreur interne CLI : ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(2);
  },
);