/**
 * render.test.ts — non-régression fonctionnelle du pipeline Phase 1.
 *
 * Couvre : validateurs du contrat (§2/§3), sanitisation d'erreur,
 * extraction d'assets, lecture du pageCount, rendus bout-en-bout
 * (HTML + PDF) de fixtures/reference.md avec preuve de neutralisation
 * des éléments hostiles, normalisation du frontmatter YAML
 * (metadata.lua : accent, logos, booléens, \today) et registre de
 * thèmes PDF (clé frontmatter `theme:`).
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LIMITS,
  validateRenderJob,
  validateRenderResult,
  type RenderJob,
} from "../src/types.js";
import {
  renderJob,
  sanitizeError,
  referencedAssetIds,
  pageCountFromLatexLog,
  sha256Hex,
  detectEngine,
  parseThemeKey,
  resolveThemeSlug,
  listThemeSlugs,
  normalizeAccentCss,
  DEFAULT_THEME,
  type LatexEngine,
} from "../src/render.js";
import { loadEnv, workerRoot } from "../src/env.js";

const fixtures = path.join(workerRoot, "fixtures");
const referenceMd = fs.readFileSync(path.join(fixtures, "reference.md"), "utf8");

/** Cherche un binaire dans PATH puis dans ~/.local/bin (pandoc y vit). */
function findBin(name: string): string | null {
  try {
    return execFileSync("which", [name], { encoding: "utf8" }).trim() || null;
  } catch {
    const home = process.env["HOME"] ?? "";
    const candidate = path.join(home, ".local", "bin", name);
    return fs.existsSync(candidate) ? candidate : null;
  }
}

const pandocBin = findBin("pandoc");
const podmanBin = findBin("podman");
const e2e = pandocBin !== null && podmanBin !== null ? describe : describe.skip;

function scratchDir(name: string): string {
  const dir = path.join(workerRoot, ".tmp", `test-${name}`);
  fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
  fs.mkdirSync(path.join(dir, "results"), { recursive: true });
  fs.mkdirSync(path.join(dir, "jobs"), { recursive: true });
  return dir;
}

function makeJob(format: "html" | "pdf", markdown: string, overrides: Partial<RenderJob> = {}): RenderJob {
  return {
    jobId: crypto.randomUUID(),
    documentId: crypto.randomUUID(),
    format,
    markdown,
    sourceHash: sha256Hex(markdown),
    assets: [],
    requestedBy: null,
    limits: { ...DEFAULT_LIMITS },
    ...overrides,
  };
}

function testEnv(name: string) {
  const dir = scratchDir(name);
  return {
    dir,
    env: loadEnv({
      uploadsDir: path.join(dir, "uploads"),
      resultsDir: path.join(dir, "results"),
      tmpDir: path.join(dir, "jobs"),
      ...(pandocBin !== null ? { pandocBin } : {}),
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Validateurs du contrat                                              */
/* ------------------------------------------------------------------ */

describe("validateRenderJob (§2)", () => {
  const base = makeJob("pdf", "# x");

  it("accepte un payload complet et valide", () => {
    const r = validateRenderJob(JSON.parse(JSON.stringify(base)));
    expect(r.ok).toBe(true);
  });

  it("rejette un jobId non-uuid", () => {
    const r = validateRenderJob({ ...base, jobId: "pas-un-uuid" });
    expect(r.ok).toBe(false);
  });

  it("rejette un format inconnu", () => {
    const r = validateRenderJob({ ...base, format: "docx" });
    expect(r.ok).toBe(false);
  });

  it("rejette des limites non positives", () => {
    const r = validateRenderJob({ ...base, limits: { ...DEFAULT_LIMITS, timeoutMs: 0 } });
    expect(r.ok).toBe(false);
  });

  it("rejette un sourceHash non sha256", () => {
    const r = validateRenderJob({ ...base, sourceHash: "abc123" });
    expect(r.ok).toBe(false);
  });

  it("accepte requestedBy user et guest", () => {
    expect(validateRenderJob({ ...base, requestedBy: { kind: "user", id: "u1" } }).ok).toBe(true);
    expect(validateRenderJob({ ...base, requestedBy: { kind: "guest", shareId: "s1" } }).ok).toBe(true);
    expect(validateRenderJob({ ...base, requestedBy: { kind: "user" } }).ok).toBe(false);
  });
});

describe("validateRenderResult (§3)", () => {
  const done = {
    jobId: crypto.randomUUID(),
    status: "done",
    resultPath: `${crypto.randomUUID()}.pdf`,
    outputBytes: 1234,
    pageCount: 3,
    timingsMs: { prepare: 1, pandoc: 2, latex: 3, total: 6 },
    error: null,
    errorKind: null,
  };

  it("accepte un résultat done", () => {
    expect(validateRenderResult(done).ok).toBe(true);
  });

  it("rejette un resultPath avec un chemin (doit être nu)", () => {
    expect(validateRenderResult({ ...done, resultPath: "/results/x.pdf" }).ok).toBe(false);
    expect(validateRenderResult({ ...done, resultPath: "a/b.pdf" }).ok).toBe(false);
  });

  it("exige error+errorKind si failed", () => {
    const failed = { ...done, status: "failed", resultPath: null, outputBytes: null, error: "boom", errorKind: "latex" };
    expect(validateRenderResult(failed).ok).toBe(true);
    expect(validateRenderResult({ ...failed, errorKind: "boom" }).ok).toBe(false);
    expect(validateRenderResult({ ...failed, error: null }).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Utilitaires purs                                                    */
/* ------------------------------------------------------------------ */

describe("sanitizeError", () => {
  it("remplace les chemins absolus et borne à 500 octets", () => {
    const long = "x".repeat(900);
    // Chemin générique (pas le home réel de l'opérateur — le dépôt est public).
    const msg = `/home/tester/projects/notebook/worker/.tmp/jobs/abc : ${long}`;
    const out = sanitizeError(msg, ["/home/tester/projects/notebook/worker/.tmp/jobs/abc"]);
    expect(out).not.toContain("/home/tester");
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(500);
  });
});

describe("referencedAssetIds", () => {
  it("extraction dédoublonnée des asset:<id>", () => {
    const ids = referencedAssetIds("![a](asset:logo) ![b](asset:logo) ![c](asset:autre-1)");
    expect(ids).toEqual(["logo", "autre-1"]);
  });

  it("liste vide sans référence", () => {
    expect(referencedAssetIds("![x](https://example.org/a.png)")).toEqual([]);
  });
});

describe("pageCountFromLatexLog", () => {
  it("lit le compte de pages du .log xelatex", async () => {
    const dir = scratchDir("pagelog");
    const file = path.join(dir, "x.log");
    await fsp.writeFile(file, "…\nOutput written on output.pdf (10 pages, 45211 bytes).\n");
    expect(await pageCountFromLatexLog(file)).toBe(10);
    await fsp.writeFile(file, "Output written on output.pdf (1 page, 100 bytes).\n");
    expect(await pageCountFromLatexLog(file)).toBe(1);
    expect(await pageCountFromLatexLog(path.join(dir, "absent.log"))).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Limites (§8)                                                        */
/* ------------------------------------------------------------------ */

e2e("limites et hard-kill", () => {
  it("échoue immédiat si markdown > maxInputBytes", async () => {
    const { env } = testEnv("limits");
    const job = makeJob("html", "x".repeat(2048), { limits: { ...DEFAULT_LIMITS, maxInputBytes: 1024 } });
    const res = await renderJob(job, { env });
    expect(res.status).toBe("failed");
    expect(res.errorKind).toBe("limits");
    expect(validateRenderResult(res).ok).toBe(true);
  });

  it("hard-kill : pandoc trop lent → errorKind timeout", async () => {
    const { env, dir } = testEnv("timeout");
    // faux « pandoc » qui dort 5 s : le deadline tue le processus
    const slow = path.join(dir, "slow-pandoc.sh");
    await fsp.writeFile(slow, "#!/bin/sh\nsleep 5\n");
    await fsp.chmod(slow, 0o755);
    const env2 = loadEnv({
      uploadsDir: env.uploadsDir,
      resultsDir: env.resultsDir,
      tmpDir: env.tmpDir,
      pandocBin: slow,
    });
    const job = makeJob("html", "# x", { limits: { ...DEFAULT_LIMITS, timeoutMs: 1_500 } });
    const res = await renderJob(job, { env: env2 });
    expect(res.status).toBe("failed");
    expect(res.errorKind).toBe("timeout");
    expect(validateRenderResult(res).ok).toBe(true);
  }, 30_000);
});

/* ------------------------------------------------------------------ */
/* Rendus bout-en-bout : neutralisation des éléments hostiles         */
/* ------------------------------------------------------------------ */

e2e("rendu HTML de reference.md", () => {
  let html = "";
  beforeAll(async () => {
    const { env, dir } = testEnv("html-e2e");
    // asset de démonstration disponible dans UPLOADS_DIR
    await fsp.copyFile(path.join(fixtures, "assets", "demo-logo.png"), path.join(env.uploadsDir, "demo-logo.png"));
    const stat = await fsp.stat(path.join(env.uploadsDir, "demo-logo.png"));
    const job = makeJob("html", referenceMd, {
      assets: [{ id: "demo-logo", relPath: "demo-logo.png", mime: "image/png", byteSize: stat.size }],
    });
    const res = await renderJob(job, { env, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    expect(validateRenderResult(res).ok).toBe(true);
    // resultPath : nom nu dans resultsDir
    expect(res.resultPath).toBe(`${job.jobId}.html`);
    expect(res.resultPath).not.toContain(path.sep);
    const out = path.join(dir, "results", res.resultPath!);
    expect(fs.existsSync(out)).toBe(true);
    html = await fsp.readFile(out, "utf8");
  }, 60_000);

  it("contient les 4 admonitions stylées", () => {
    for (const kind of ["info", "warning", "danger", "tip"]) {
      expect(html).toContain(`class="admonition ${kind}"`);
    }
  });

  it("injecte le CSS d'aperçu : feuille A4, admonitions à angles vifs", () => {
    // Plusieurs blocs <style> possibles (template pandoc + preview.css du
    // worker) : on isole celui qui porte les admonitions.
    const style = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)]
      .map((m) => m[1] ?? "")
      .find((s) => s.includes(".admonition.info")) ?? "";
    expect(style).toContain(".admonition.info");
    // Angles vifs comme les tcolorbox du template LaTeX (refonte 2026-12-17 :
    // l'aperçu rapide imite la page PDF « Glacis »).
    expect(style).toMatch(/\.admonition\s*\{[^}]*border-radius:\s*0/);
    // Le body EST la feuille : A4 (21cm, marges 2.5cm comme geometry) — le
    // `36em` du template pandoc par défaut est annulé. Le bloc s'arrête à
    // l'accolade fermante (les commentaires CSS peuvent contenir des
    // accolades : \linespread{1.1}) ; pandoc indente le contenu de -H de
    // 2 espaces, d'où \s* avant l'accolade.
    const bodyBlock = style.match(/body\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? "";
    const mw = bodyBlock.match(/max-width:\s*([^;}]+)/)?.[1]?.trim();
    expect(mw === "21cm").toBe(true);
  });

  it("alias de la syntaxe du template : note→info, important→danger", () => {
    // `::: note` previewe comme une info, `::: important` comme un danger :
    // deux occurrences de chaque classe (contractuel + alias).
    const count = (cls: string): number => (html.match(new RegExp(`class="admonition ${cls}"`, "g")) ?? []).length;
    expect(count("info")).toBeGreaterThanOrEqual(2);
    expect(count("danger")).toBeGreaterThanOrEqual(2);
    expect(html).toContain("Ceci est une note (syntaxe du template).");
    expect(html).toContain("Ceci est un point critique (syntaxe du template).");
    // Attribut title= : le contenu survit (le titre HTML reste la classe).
    expect(html).toContain("Ceci est un avertissement avec titre surchargé.");
  });

  it("neutralise le HTML brut (script)", () => {
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("alert(");
    expect(html).not.toContain("document.write");
  });

  it("neutralise \\write18 et javascript:", () => {
    expect(html).not.toContain("write18");
    expect(html).not.toContain("javascript:");
  });

  it("F4 : le lien markdown en javascript: survit avec href réécrit en #", () => {
    // Avant le correctif (handler Link en `return nil`), la modification
    // en place était jetée : le href `javascript:alert(1)` survivait.
    expect(html).toContain('<a href="#"');
    expect(html).toContain("cliquez ici");
  });

  it("neutralise l'image externe (pas d'URL distante inlinée)", () => {
    expect(html).not.toContain("https://example.org/remote.png");
  });

  it("résout l'asset asset:demo-logo (image inlinée data:)", () => {
    expect(html).toContain("<img");
    expect(html).toContain("data:image/png");
  });

  it("rend tableaux, maths et code", () => {
    expect(html).toContain("<table");
    expect(html).toContain("<math"); // MathML par défaut en HTML
    expect(html).toContain("<code");
  });
});

/* ------------------------------------------------------------------ */
/* Décoration HTML : parité avec la page PDF (refonte 2026-12-17)     */
/* ------------------------------------------------------------------ */

e2e("décoration HTML de l'aperçu rapide", () => {
  const baseFrontmatter = [
    "---",
    'title: "Titre décoré"',
    'subtitle: "Sous-titre"',
    'author: "Auteur Test"',
    "institution: \"Équipe Test\"",
    'version: "9.9"',
    'confidentiality: "Confidentiel"',
    'copyright: "© Test"',
    "---",
    "",
    "# Première section",
    "",
    "Contenu.",
    "",
  ].join("\n");

  async function renderDecorated(overrides: string): Promise<string> {
    // Les clés de test sont INSÉRÉES dans le frontmatter (avant le
    // délimiteur fermant), pas ajoutées dans le corps.
    const idx = baseFrontmatter.indexOf("\n---\n");
    const md = `${baseFrontmatter.slice(0, idx)}\n${overrides}\n${baseFrontmatter.slice(idx)}`;
    const { env } = testEnv("decorate");
    const job = makeJob("html", md);
    const res = await renderJob(job, { env });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    const out = path.join(env.resultsDir, res.resultPath!);
    return fsp.readFile(out, "utf8");
  }

  it("injecte entête/pied courants, institution et bureau", async () => {
    const html = await renderDecorated("");
    // Entête : titre à gauche, première section à droite (\rightmark).
    expect(html).toContain('<div class="nb-runhead"');
    expect(html).toContain('<span class="nb-runhead-title">Titre décoré</span>');
    expect(html).toContain('<span class="nb-runhead-mark">Première section</span>');
    // Pied : auteurs + version · confidentialité + copyright.
    expect(html).toContain('<div class="nb-runfoot"');
    expect(html).toContain("Auteur Test");
    expect(html).toContain("9.9 · Confidentiel");
    expect(html).toContain("© Test");
    // Institution réinjectée dans l'entête de titre (le template pandoc
    // HTML ne l'émet pas).
    expect(html).toContain('<p class="institution">Équipe Test</p>');
    // Pas de numérotation ni de couverture sans les clés correspondantes
    // (les classes subsistent dans le CSS : on vérifie les attributs de
    // <body>, pas la simple présence de la chaîne).
    expect(html).not.toMatch(/<body[^>]*nb-numbered/);
    expect(html).not.toMatch(/<body[^>]*data-cover/);
  }, 60_000);

  it("numbersections ajoute la classe de numérotation", async () => {
    const html = await renderDecorated("numbersections: true");
    expect(html).toMatch(/<body[^>]*class="[^"]*nb-numbered/);
  }, 60_000);

  it("titlepage : data-cover et plus d'entêtes/pieds", async () => {
    const html = await renderDecorated("titlepage: true");
    expect(html).toMatch(/<body[^>]*data-cover="on"/);
    // Les DIV injectés disparaissent (les CLASSES subsistent dans le CSS).
    expect(html).not.toContain('<div class="nb-runhead"');
    expect(html).not.toContain('<div class="nb-runfoot"');
  }, 60_000);

  it("titlepage : la garde ne montre que le titre (CSS)", async () => {
    // Choix utilisateur 2026-12-18 : sous-titre, auteur, institution et
    // date sont masqués sur la première page de l'aperçu rapide.
    const html = await renderDecorated("titlepage: true");
    const style =
      [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)]
        .map((m) => m[1] ?? "")
        .find((s) => s.includes(".admonition.info")) ?? "";
    expect(style).toMatch(
      /data-cover='on'\] header#title-block-header \.subtitle,[\s\S]{0,220}?display:\s*none/,
    );
  }, 60_000);

  it("frontmatter composé : deux blocs, fusion pandoc (dernier gagnant)", async () => {
    // Le frontmatter de l'app est COMPOSÉ : composeMarkdown place le bloc
    // de la Y.Map `meta` (paramètres du panneau) en tête, puis le bloc tapé
    // dans le corps. Pandoc fusionne les deux blocs ; la décoration doit
    // faire de même (sinon `titlepage:` tapé dans le corps est ignoré).
    const md = [
      "---",
      'title: "Titre du panneau"',
      "numbersections: true",
      "---",
      "---",
      'title: "Titre tapé"',
      "titlepage: true",
      "---",
      "",
      "# Section",
      "",
    ].join("\n");
    const { env } = testEnv("compose-fm");
    const job = makeJob("html", md);
    const res = await renderJob(job, { env });
    expect(res.status).toBe("done");
    const html = await fsp.readFile(path.join(env.resultsDir, res.resultPath!), "utf8");
    // titlepage du bloc tapé (2e) pris en compte…
    expect(html).toMatch(/<body[^>]*data-cover="on"/);
    // …numbersections du bloc panneau (1er) conservé (fusion, pas écrasement)
    expect(html).toMatch(/<body[^>]*nb-numbered/);
    // titre : le DERNIER bloc gagne (comme pandoc)
    expect(html).toContain("Titre tapé");
    expect(html).not.toContain("Titre du panneau");
  }, 60_000);

  it("logo-header : data URI inliné dans l'entête courante", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );
    const { dir, env } = testEnv("logo-header");
    await fsp.writeFile(path.join(dir, "uploads", "entete.png"), png);
    const md = [
      "---",
      'title: "Doc avec logo"',
      "logo-header: entete.png",
      "---",
      "",
      "# Section",
      "",
    ].join("\n");
    const assets = [{ id: "asset-1", relPath: "entete.png", mime: "image/png", byteSize: png.length }];
    const job = makeJob("html", md, { assets });
    const res = await renderJob(job, { env });
    expect(res.status).toBe("done");
    const html = await fsp.readFile(path.join(env.resultsDir, res.resultPath!), "utf8");
    expect(html).toContain('class="nb-runhead-logo"');
    expect(html).toContain(`data:image/png;base64,${png.toString("base64")}`);

    // Valeur booléenne (repli metadata.lua) → pas de logo.
    const job2 = makeJob("html", md.replace("logo-header: entete.png", "logo-header: true"), {
      assets,
    });
    const res2 = await renderJob(job2, { env });
    expect(res2.status).toBe("done");
    const html2 = await fsp.readFile(path.join(env.resultsDir, res2.resultPath!), "utf8");
    // La CLASSE subsiste dans le CSS inliné : on cible l'`<img>` injecté.
    expect(html2).not.toContain('<img class="nb-runhead-logo"');
  }, 60_000);

  it("accent : surcharge --nb-accent en hex normalisé", async () => {
    const html = await renderDecorated('accent: "#7A3B2E"');
    expect(html).toContain("--nb-accent: #7a3b2e");
  }, 60_000);

  it("toc : la table des matières est peuplée (drapeau explicite)", async () => {
    // Le writer HTML de pandoc ignore la metadata `toc:` — render.ts pose
    // --table-of-contents ; sans quoi le <nav> reste vide.
    const html = await renderDecorated("toc: true");
    const nav = html.match(/<nav id="TOC"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
    expect(nav).toContain("<li>");
    // Le texte du titre peut être replié sur plusieurs lignes par pandoc.
    expect(nav).toMatch(/Première\s+section/);
  }, 60_000);

  it("toc sans toc-title : titre « Contents » injecté devant le nav", async () => {
    // Le PDF imprime \contentsname ; le writer HTML n'émet que la liste —
    // decoratePreviewHtml injecte le titre par défaut du writer LaTeX.
    const html = await renderDecorated("toc: true");
    expect(html).toContain('<h2 id="toc-title">Contents</h2>');
    expect(html.indexOf('<h2 id="toc-title">')).toBeLessThan(
      html.indexOf('<nav id="TOC"'),
    );
  }, 60_000);

  it("toc avec toc-title : l'en-tête pandoc est conservé sans doublon", async () => {
    const html = await renderDecorated("toc: true\ntoc-title: Sommaire");
    expect(html.match(/<h2 id="toc-title">/g)).toHaveLength(1);
    expect(html).toContain("Sommaire");
    expect(html).not.toContain(">Contents<");
  }, 60_000);

  it("accent invalide : pas de surcharge (valeur du thème)", () => {
    expect(normalizeAccentCss("#GGHHII")).toBeNull();
    expect(normalizeAccentCss("bleu")).toBeNull();
    expect(normalizeAccentCss("#7A3B2E")).toBe("#7a3b2e");
    expect(normalizeAccentCss("7A3")).toBe("#77aa33");
  });

  it("valeurs hostiles du frontmatter échappées", async () => {
    const { env } = testEnv("decorate");
    const md = [
      "---",
      'title: "X <script>alert(1)</script>"',
      "---",
      "",
      "# Section",
      "",
      "Contenu.",
      "",
    ].join("\n");
    const job = makeJob("html", md);
    const res = await renderJob(job, { env });
    expect(res.status).toBe("done");
    const html = await fsp.readFile(path.join(env.resultsDir, res.resultPath!), "utf8");
    // Le titre frontmatter est injecté échappé dans l'entête courante.
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert");
  }, 60_000);
});

e2e("légendes de blocs de code (attribut caption)", () => {
  // Document dont TOUT le code porte un caption : c'est le cas limite où
  // pandoc ne remplit pas highlighting-macros (aucun CodeBlock subsistant
  // après callouts.lua) — le repli tango du template prend le relais.
  const captionedMd = [
    "# Doc légendé",
    "",
    '```{caption="Première légende" .js}',
    "const x = 1;",
    "```",
    "",
    "```",
    "brut sans légende",
    "```",
    "",
    '```{caption="Seconde légende" .lua}',
    "local y = 2",
    "```",
    "",
  ].join("\n");

  let tex = "";
  let pdfPath = "";
  let html = "";

  beforeAll(async () => {
    const { env, dir } = testEnv("caption-e2e");
    const engine = await detectEngine(env);
    const pdfJob = makeJob("pdf", captionedMd);
    const pdfRes = await renderJob(pdfJob, { env, engine, keepTmp: true });
    expect(pdfRes.status).toBe("done");
    expect(validateRenderResult(pdfRes).ok).toBe(true);
    pdfPath = path.join(dir, "results", pdfRes.resultPath!);
    tex = await fsp.readFile(path.join(env.tmpDir, pdfJob.jobId, "output.tex"), "utf8");
    const htmlJob = makeJob("html", captionedMd);
    const htmlRes = await renderJob(htmlJob, { env });
    expect(htmlRes.status).toBe("done");
    html = await fsp.readFile(path.join(env.resultsDir, htmlRes.resultPath!), "utf8");
  }, 120_000);

  it("PDF : codebox titré « Listing N. » par bloc légendé", () => {
    expect(tex).toContain(
      "\\begin{codeboxtitled}[Listing~\\stepcounter{tplcode}~\\thetplcode.~Première légende]",
    );
    expect(tex).toContain(
      "\\begin{codeboxtitled}[Listing~\\stepcounter{tplcode}~\\thetplcode.~Seconde légende]",
    );
    // Bloc sans légende : codebox intact (non titré).
    expect(tex).toContain("\\begin{codebox}\n\\begin{Verbatim}");
    // Repli tango : aucun CodeBlock subsistant → variable vide → les
    // macros de coloration viennent du $else$ du template.
    expect(tex).toContain("\\newcommand{\\AlertTok}");
    expect(tex).toContain("\\DefineVerbatimEnvironment{Highlighting}");
  });

  it("PDF : fichier valide", async () => {
    const buf = await fsp.readFile(pdfPath);
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
  });

  it("HTML : figure native + figcaption par bloc légendé", () => {
    expect(html).toContain("<figcaption>Première légende</figcaption>");
    expect(html).toContain("<figcaption>Seconde légende</figcaption>");
    expect(html).toContain("<figure>");
    // Bloc sans légende : pas de figure (pré brut).
    expect(html).toContain("brut sans légende");
    expect(html).not.toContain("<figcaption>brut sans légende</figcaption>");
  });

  it("CSS d'aperçu : compteur « Listing N. » pour les figures de code", () => {
    const css = fs.readFileSync(path.join(workerRoot, "style", "preview.css"), "utf8");
    expect(css).toContain("counter-reset: nbfig nbcode");
    expect(css).toContain('content: "Listing " counter(nbcode)');
  });
});

e2e("rendu PDF de reference.md", () => {
  let tex = "";
  let pdfPath = "";
  let pageCount = 0;
  let engine: LatexEngine | null = null;

  beforeAll(async () => {
    const { env, dir } = testEnv("pdf-e2e");
    await fsp.copyFile(path.join(fixtures, "assets", "demo-logo.png"), path.join(env.uploadsDir, "demo-logo.png"));
    const stat = await fsp.stat(path.join(env.uploadsDir, "demo-logo.png"));
    engine = await detectEngine(env);
    const job = makeJob("pdf", referenceMd, {
      assets: [{ id: "demo-logo", relPath: "demo-logo.png", mime: "image/png", byteSize: stat.size }],
    });
    const res = await renderJob(job, { env, engine, keepTmp: true });
    expect(res.status).toBe("done");
    expect(validateRenderResult(res).ok).toBe(true);
    expect(res.resultPath).toBe(`${job.jobId}.pdf`);
    pdfPath = path.join(dir, "results", res.resultPath!);
    pageCount = res.pageCount ?? 0;
    // le répertoire de tâche est conservé : inspecter le .tex intermédiaire
    const jobDir = path.join(env.tmpDir, job.jobId);
    tex = await fsp.readFile(path.join(jobDir, "output.tex"), "utf8");
  }, 120_000);

  it("produit un PDF valide avec pageCount ≥ 1", async () => {
    const buf = await fsp.readFile(pdfPath);
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
    expect(pageCount).toBeGreaterThanOrEqual(1);
    // recoupement avec pdfinfo (présent sur l'hôte)
    try {
      const info = execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" });
      const m = info.match(/Pages:\s+(\d+)/);
      if (m !== null) expect(Number(m[1])).toBe(pageCount);
    } catch {
      /* pdfinfo absent : on garde le comptage du .log */
    }
  });

  it("le .tex utilise le template Erinnom/pdf-template", () => {
    // Le template pandoc du dépôt est bien le squelette du document :
    // documentclass article + chargement du style du template.
    expect(tex).toContain("\\documentclass[a4paper,11pt]{article}");
    expect(tex).toContain("\\usepackage{template-style}");
    // Le style vendoré porte la palette Glacis du template et la police Carlito.
    const sty = fs.readFileSync(
      path.join(workerRoot, "style", "themes", "default", "template-style.sty"),
      "utf8",
    );
    expect(sty).toContain("\\definecolor{accent}");
    expect(sty).toContain("Carlito");
  });

  it("le .tex contient les encadrés du template et l'asset, pas d'hostiles", () => {
    // Syntaxe du contrat (.info/.warning/.danger/.tip) → environnements
    // tcolorbox du template avec les titres par défaut.
    expect(tex).toContain("\\begin{calloutnote}{Note}");
    expect(tex).toContain("\\begin{calloutwarning}{Attention}");
    expect(tex).toContain("\\begin{calloutimportant}{Important}");
    expect(tex).toContain("\\begin{callouttip}{Astuce}");
    // Alias de la syntaxe native du template (note/important) : mêmes
    // environnements que les classes canoniques correspondantes.
    expect((tex.match(/\\begin\{calloutnote\}\{Note\}/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((tex.match(/\\begin\{calloutimportant\}\{Important\}/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // Attribut title= surchargé.
    expect(tex).toContain("\\begin{calloutwarning}{Titre personnalisé}");
    // Bloc sans langage → encadré codebox (callouts.lua).
    expect(tex).toContain("\\begin{codebox}");
    // Bloc avec attribut caption= → codebox titré « Listing N. »
    // (callouts.lua ; le chemin mixte où highlighting-macros est
    // rempli par les CodeBlocks non légendés restants).
    expect(tex).toContain(
      "\\begin{codeboxtitled}[Listing~\\stepcounter{tplcode}~\\thetplcode.~Salutation]",
    );
    // Tableaux re-stylés par callouts.lua (en-tête coloré).
    expect(tex).toContain("\\cellcolor{accent}");
    expect(tex).toContain("demo-logo.png");
    expect(tex).not.toContain("<script>");
    expect(tex).not.toContain("write18");
    expect(tex).not.toContain("javascript:");
  });
});

/* ------------------------------------------------------------------ */
/* Frontmatter YAML : normalisation par metadata.lua (contrat §6)     */
/* ------------------------------------------------------------------ */

/** Document de test du frontmatter : l'asset `demo-logo` n'est référencé
 *  QUE par le frontmatter (pas de `asset:<id>` dans le corps) — c'est donc
 *  metadata.lua qui doit le copier depuis UPLOADS_DIR. */
const fmDoc = `---
title: "Rapport metadata"
author: "Notebook"
toc: true
numbersections: true
accent: "#FF5733"
logo: demo-logo
logo-header: sub/logo.png
listings: "true"
svg: "FALSE"
multirow: "peut-etre"
strikeout: "True"
titlepage: true
---

# Chapitre un

Contenu du document.
`;

async function putDemoAsset(env: ReturnType<typeof loadEnv>): Promise<number> {
  await fsp.mkdir(path.join(env.uploadsDir, "sub"), { recursive: true });
  const dest = path.join(env.uploadsDir, "sub", "logo.png");
  await fsp.copyFile(path.join(fixtures, "assets", "demo-logo.png"), dest);
  const stat = await fsp.stat(dest);
  return stat.size;
}

e2e("frontmatter normalisé (PDF)", () => {
  let tex = "";
  let jobDir = "";
  let engine: LatexEngine | null = null;

  beforeAll(async () => {
    const { env } = testEnv("metadata-pdf");
    const byteSize = await putDemoAsset(env);
    engine = await detectEngine(env);
    const job = makeJob("pdf", fmDoc, {
      assets: [{ id: "demo-logo", relPath: "sub/logo.png", mime: "image/png", byteSize }],
    });
    const res = await renderJob(job, { env, engine, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    jobDir = path.join(env.tmpDir, job.jobId);
    tex = await fsp.readFile(path.join(jobDir, "output.tex"), "utf8");
  }, 120_000);

  it("accent normalisé en RRGGBB (le `#` échappé par pandoc casse \\definecolor)", () => {
    expect(tex).toContain("\\definecolor{accent}{HTML}{FF5733}");
    expect(tex).not.toContain("\\#FF5733");
  });

  it("logo (par id) et logo-header (par relPath) résolus, fichier copié", () => {
    expect(tex).toContain("\\renewcommand{\\tplLogo}{assets/demo-logo.png}");
    expect(tex).toContain("\\renewcommand{\\tplHeaderLogo}{assets/demo-logo.png}");
    expect(fs.existsSync(path.join(jobDir, "assets", "demo-logo.png"))).toBe(true);
  });

  it("booléens normalisés : chaînes true/false → booléens, invalide supprimé", () => {
    expect(tex).toContain("\\tableofcontents"); // toc: true
    expect(tex).toContain("\\setcounter{secnumdepth}{3}"); // numbersections: true
    expect(tex).toContain("\\newcommand{\\passthrough}[1]{#1}"); // listings: "true"
    expect(tex).toContain("\\usepackage{soul}"); // strikeout: "True"
    expect(tex).toContain("\\tplMakeCover"); // titlepage: true
    expect(tex).not.toContain("\\usepackage{svg}"); // svg: "FALSE" → faux
    expect(tex).not.toContain("\\usepackage{multirow}"); // multirow: "peut-etre" → supprimé
  });
});

e2e("frontmatter invalide : clés supprimées (PDF)", () => {
  let tex = "";
  let engine: LatexEngine | null = null;

  beforeAll(async () => {
    const { env } = testEnv("metadata-invalid");
    engine = await detectEngine(env);
    const job = makeJob("pdf", `---
title: "Accent invalide"
accent: "#GGHHII"
toc: "false"
---

# x
`);
    const res = await renderJob(job, { env, engine, keepTmp: true });
    expect(res.status).toBe("done");
    tex = await fsp.readFile(path.join(env.tmpDir, job.jobId, "output.tex"), "utf8");
  }, 120_000);

  it("hex invalide → clé supprimée ; chaîne \"false\" → booléen faux", () => {
    // accent supprimé : le bloc $if(accent)$ du template ne se déclenche
    // pas (repli : palette par défaut du template, hors .tex).
    expect(tex).not.toContain("\\definecolor{accent}");
    // sans normalisation, "false" (chaîne non vide) serait VRAI pour
    // $if(toc)$ : le filtre le convertit en MetaBool(false).
    expect(tex).not.toContain("\\tableofcontents");
  });
});

e2e("frontmatter : pas de fuite en HTML", () => {
  let html = "";

  beforeAll(async () => {
    const { env, dir } = testEnv("metadata-html");
    const byteSize = await putDemoAsset(env);
    const job = makeJob("html", fmDoc, {
      assets: [{ id: "demo-logo", relPath: "sub/logo.png", mime: "image/png", byteSize }],
    });
    const res = await renderJob(job, { env, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    html = await fsp.readFile(path.join(dir, "results", res.resultPath!), "utf8");
  }, 60_000);

  it("le bloc YAML est parsé en metadata, pas recopié dans le corps", () => {
    // Le <head> porte le CSS d'aperçu (comments, tags d'exemple dedans) :
    // seule la zone APRÈS </head> est inspectée pour les fuites YAML.
    const body = html.slice(html.indexOf("</head>"));
    expect(body).not.toContain("title:");
    expect(body).not.toContain("logo:");
    expect(body).not.toContain("\n---");
    // le titre arrive bien par la metadata (balise <title> autonome)
    expect(html).toContain("<title>Rapport metadata</title>");
  });
});

/* ------------------------------------------------------------------ */
/* \today : résolution à la compilation (metadata.lua, contrat §6)     */
/* ------------------------------------------------------------------ */

/** Document de test « \today » : la clé date du frontmatter ET le corps
 *  contiennent le marqueur. En sortie LaTeX les deux deviennent la
 *  commande brute \today (résolution XeLaTeX) ; en HTML, la date du jour
 *  formatée JJ/MM/AAAA. « \todayfoo » (autre nom de commande) traverse. */
const todayDoc = `---
title: "Rapport du jour"
date: \\today
---

Rendu le \\today, sous \\today. \\todayfoo, puis \\today?
`;

e2e("\\today : frontmatter et corps résolus (PDF)", () => {
  let tex = "";
  let pdfPath = "";
  let engine: LatexEngine | null = null;

  beforeAll(async () => {
    const { env, dir } = testEnv("today-pdf");
    engine = await detectEngine(env);
    const job = makeJob("pdf", todayDoc);
    const res = await renderJob(job, { env, engine, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    pdfPath = path.join(dir, "results", res.resultPath!);
    tex = await fsp.readFile(path.join(env.tmpDir, job.jobId, "output.tex"), "utf8");
  }, 120_000);

  it("la date metadata devient \\date{\\today} : commande brute, pas de littéral échappé", () => {
    // sans normalisation, la chaîne metadata serait échappée par pandoc
    // (\textbackslash today) → littéral dans le PDF ; le filtre réécrit
    // RawInline("latex", "\today"), résolu par XeLaTeX à la compilation.
    expect(tex).toContain("\\date{\\today}");
    // aucun « \today » échappé en littéral — lookahead : « \todayfoo »
    // (autre nom de commande) est conservé et contient la sous-chaîne.
    expect(tex).not.toMatch(/\\textbackslash today(?![A-Za-z])/);
  });

  it("le corps : marqueurs résolus, \\todayfoo (autre commande) conservé", () => {
    expect(tex).toContain("Rendu le \\today, sous \\today.");
    expect(tex).toContain("puis \\today?");
    // collé à une lettre : ce n'est pas le marqueur → texte échappé normal
    expect(tex).toContain("\\textbackslash todayfoo");
  });

  it("le PDF compile : \\today résolu par XeLaTeX (jour et année du jour)", async () => {
    const buf = await fsp.readFile(pdfPath);
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
    // recoupement pdftotext (présent sur l'hôte) : la date du jour figure
    // dans le texte extrait — aucun « \today » littéral non résolu.
    try {
      const text = execFileSync("pdftotext", [pdfPath, "-"], { encoding: "utf8" });
      const now = new Date();
      expect(text).toContain(String(now.getDate()));
      expect(text).toContain(String(now.getFullYear()));
      expect(text).not.toContain("\\today");
    } catch {
      /* pdftotext absent : la vérification du .tex suffit */
    }
  });
});

e2e("\\today : date du jour en HTML", () => {
  let html = "";

  beforeAll(async () => {
    const { env, dir } = testEnv("today-html");
    const job = makeJob("html", todayDoc);
    const res = await renderJob(job, { env, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    html = await fsp.readFile(path.join(dir, "results", res.resultPath!), "utf8");
  }, 60_000);

  it("date metadata et corps → date du jour JJ/MM/AAAA, pas de littéral", () => {
    // en HTML le latex brut serait ignoré : le filtre substitue os.date
    // côté Lua (même jour, même machine).
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const dateStr = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
    expect(html).toContain(`class="date">${dateStr}`);
    expect(html).toContain(`Rendu le ${dateStr}, sous ${dateStr}.`);
    // aucun « \today » brut — lookahead : « \todayfoo » est conservé intact
    expect(html).not.toMatch(/\\today(?![A-Za-z])/);
    // \todayfoo traverse intact (autre nom de commande)
    expect(html).toContain("\\todayfoo");
  });
});

/* ------------------------------------------------------------------ */
/* Registre de thèmes PDF : clé frontmatter `theme:` (contrat §5/§6)  */
/* ------------------------------------------------------------------ */

describe("parseThemeKey / resolveThemeSlug (§5/§6)", () => {
  it("extrait la clé theme du frontmatter (nue ou quotée)", () => {
    expect(parseThemeKey("---\ntheme: sobre\n---\n\ncorps\n")).toBe("sobre");
    expect(parseThemeKey('---\ntitle: "T"\ntheme: "sobre"\n---\n\ncorps\n')).toBe("sobre");
    expect(parseThemeKey("---\ntheme:\tdefault\n---\n\nx\n")).toBe("default");
  });

  it("retourne null sans frontmatter, sans clé, ou hors bloc", () => {
    expect(parseThemeKey("# Sans frontmatter\nteme: sobre\n")).toBeNull();
    expect(parseThemeKey("---\ntitle: T\n---\n\ntheme: sobre\n")).toBeNull(); // hors bloc
    expect(parseThemeKey("---\ntheme-slash: x\ntheme: \n---\n\nx\n")).toBeNull(); // vide
    // clé indentée (imbriquée YAML) : pas la clé racine
    expect(parseThemeKey("---\nmeta:\n  theme: x\n---\n\nx\n")).toBeNull();
    // commentaire YAML
    expect(parseThemeKey("---\n# theme: x\n---\n\nx\n")).toBeNull();
  });

  it("allowlist = noms de dossiers ; inconnu ou absent → default", () => {
    const styleDir = path.join(workerRoot, "style");
    const slugs = listThemeSlugs(styleDir);
    expect(slugs).toContain("default");
    expect(slugs).toContain("sobre");
    expect(resolveThemeSlug("---\ntheme: sobre\n---\n\nx\n", styleDir)).toBe("sobre");
    expect(resolveThemeSlug("---\ntheme: inconnu\n---\n\nx\n", styleDir)).toBe(DEFAULT_THEME);
    expect(resolveThemeSlug("# sans frontmatter\n", styleDir)).toBe(DEFAULT_THEME);
    expect(resolveThemeSlug("---\ntitle: T\n---\n\nx\n", styleDir)).toBe(DEFAULT_THEME);
  });
});

e2e("thème sobre : PDF rendu avec le style du thème", () => {
  let tex = "";
  let log = "";
  let pageCount = 0;
  let engine: LatexEngine | null = null;

  beforeAll(async () => {
    const { env } = testEnv("theme-sobre");
    engine = await detectEngine(env);
    const job = makeJob("pdf", `---
title: "Document sobre"
theme: sobre
---

# Chapitre

::: note
Encadré de note.
:::

\`\`\`
bloc de code sans langage
\`\`\`
`);
    const res = await renderJob(job, { env, engine, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    pageCount = res.pageCount ?? 0;
    const jobDir = path.join(env.tmpDir, job.jobId);
    tex = await fsp.readFile(path.join(jobDir, "output.tex"), "utf8");
    log = await fsp.readFile(path.join(jobDir, "output.log"), "utf8");
  }, 120_000);

  it("le .tex porte la signature du thème sobre (template + filtre de thème)", () => {
    // marqueur du template du thème
    expect(tex).toContain("THEME : sobre");
    // filtre de thème <themeDir>/filters/sobre.lua (après les globaux) :
    // marqueur spécifique émis en tête du corps du document
    expect(tex).toContain("FILTRE-DE-THEME : sobre");
    // les environnements du sty sobre sont bien émis par les filtres
    expect(tex).toContain("\\begin{calloutnote}{Note}");
    expect(tex).toContain("\\begin{codebox}");
  });

  it("le .log atteste le chargement du template-style.sty du thème", () => {
    // signature \ProvidesPackage du sty sobre (le .log porte la ligne
    // « Package: template-style <date> Theme sobre — Notebook »).
    expect(log).toMatch(/Package: template-style .*Theme sobre/);
  });

  it("PDF valide avec au moins une page", () => {
    expect(pageCount).toBeGreaterThanOrEqual(1);
  });
});

e2e("thème inconnu : repli sur default", () => {
  let tex = "";
  let engine: LatexEngine | null = null;

  beforeAll(async () => {
    const { env } = testEnv("theme-inconnu");
    engine = await detectEngine(env);
    const job = makeJob("pdf", `---
title: "Thème fantôme"
theme: nexistepas
---

# x
`);
    const res = await renderJob(job, { env, engine, keepTmp: true });
    expect(res.status).toBe("done");
    expect(res.error).toBeNull();
    tex = await fsp.readFile(path.join(env.tmpDir, job.jobId, "output.tex"), "utf8");
  }, 120_000);

  it("le .tex est celui du thème default (provenance Erinnom, pas de marqueur sobre)", () => {
    expect(tex).toContain("Erinnom/pdf-template");
    expect(tex).toContain("\\usepackage{template-style}");
    expect(tex).not.toContain("THEME : sobre");
    expect(tex).not.toContain("FILTRE-DE-THEME");
  });
});