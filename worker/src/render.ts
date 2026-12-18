/**
 * render.ts — pipeline unique partagé CLI ↔ future tâche BullMQ.
 *
 * Implémente fidèlement contracts/render-job.md §4 :
 *   1. préparation   : TMP_DIR/<jobId>/, input.md, copie des assets, manifeste ;
 *   2. réécriture    : déléguée au filtre Lua assets.lua (option prévue par le §4.2) ;
 *   3. pandoc        : drapeaux §5 (--sandbox, -raw_tex-raw_attribute, filtres §6,
 *                      --resource-path, registre de thèmes : --template du thème
 *                      sélectionné par la clé frontmatter `theme:`, repli `default`) ;
 *   4. XeLaTeX       : via le « engine » abstrait (binaire ou podman), jusqu'à
 *                      3 passes jusqu'à stabilisation des références ;
 *   5. post-traitement : validation (%PDF, taille, pageCount) + déplacement vers
 *                      RESULTS_DIR/<jobId>.<ext> ;
 *   6. nettoyage     : suppression du répertoire de tâche, toujours ;
 *   7. retour        : RenderResult (§3) avec timingsMs (§7).
 *
 * Le code est destiné à tourner tel quel dans le conteneur worker de
 * production : aucun chemin codé en dur (tout via WorkerEnv), aucun secret.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { workerRoot, type WorkerEnv } from "./env.js";
import {
  type AssetManifestEntry,
  type ErrorKind,
  type RenderJob,
  type RenderResult,
  type RenderTimings,
} from "./types.js";

/* ------------------------------------------------------------------ */
/* Constantes (valeurs du contrat + bornes motivées, voir rapport)     */
/* ------------------------------------------------------------------ */

/** Borne par image (contrat §8 : « image > 5 MiB … placeholder »). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Nombre d'images par document au-delà duquel les excédentes deviennent
 *  des placeholders (contrat §8 : « trop d'images », valeur non fixée par
 *  le contrat — choix documenté dans REPORT-phase1.md). */
export const MAX_IMAGES_PER_DOC = 50;
/** Passes XeLaTeX maximum (contrat §4.4). */
export const LATEX_MAX_PASSES = 3;

/* ------------------------------------------------------------------ */
/* Registre de thèmes PDF (§5/§6 : worker/style/themes/<slug>/)       */
/* ------------------------------------------------------------------ */

/** Sous-dossier de STYLE_DIR hébergeant les thèmes. */
export const THEMES_SUBDIR = "themes";
/** Thème appliqué quand la clé `theme` est absente ou inconnue. */
export const DEFAULT_THEME = "default";

/** Thèmes disponibles = noms des dossiers sous <styleDir>/themes/
 *  (l'allowlist EST la liste des dossiers : ajouter un thème =
 *  créer son dossier). */
export function listThemeSlugs(styleDir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(styleDir, THEMES_SUBDIR), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** Clé `theme:` du frontmatter, parsée par regex simple : blocs
 *  `---…---` consécutifs FUSIONNÉS (dernier gagnant), clé en début de
 *  ligne (non indentée), caractères [A-Za-z0-9_-]. `null` si absent ou
 *  si la valeur contient d'autres caractères. */
export function parseThemeKey(markdown: string): string | null {
  /* Fusion des blocs (voir mergedFrontmatter) : un `theme:` dans le bloc
     tapé prime sur celui de la Y.Map `meta`, comme pour pandoc. */
  const fm = mergedFrontmatter(markdown);
  const v = fm !== null ? (fm.get("theme") ?? null) : null;
  return v !== null && /^[A-Za-z0-9_-]+$/.test(v) ? v : null;
}

/** Sélection du thème : clé absente ou hors allowlist → `default`. */
export function resolveThemeSlug(markdown: string, styleDir: string): string {
  const key = parseThemeKey(markdown);
  if (key === null) return DEFAULT_THEME;
  return listThemeSlugs(styleDir).includes(key) ? key : DEFAULT_THEME;
}

/* ------------------------------------------------------------------ */
/* Décoration de l'aperçu HTML (parité avec le PDF « Glacis »)        */
/* ------------------------------------------------------------------ */

/** Extrait les blocs de frontmatter `---…---` CONSÉCUTIFS en tête du
 *  document (bruts, sans les délimiteurs). Le frontmatter de l'app est
 *  COMPOSÉ : le bloc de la Y.Map `meta` (paramètres du panneau) précède le
 *  bloc tapé/collé dans le corps — pandoc fusionne les deux et, pour un
 *  scalaire, le DERNIER bloc gagne (vérifié sur pandoc 3.14). Même regex
 *  que parseThemeKey, appliquée en boucle. */
function frontmatterBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  let rest = markdown;
  for (;;) {
    const fm = rest.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm === null || fm[1] === undefined) break;
    blocks.push(fm[1]);
    /* Lignes vides tolérées entre deux blocs : composeMarkdown assemble
       « bloc\n corps » (un seul \n) et pandoc admet des blocs séparés par
       des lignes vides. Un `---` isolé du corps (ligne horizontale) ne
       formera pas de bloc : le délimiteur fermant est obligatoire. */
    rest = rest.slice(fm[0].length).replace(/^(?:\r?\n)+/, "");
  }
  return blocks;
}

/** Frontmatter FUSIONNÉ : tous les blocs en tête, pour chaque clé le dernier
 *  bloc gagne (comportement pandoc). `null` si aucun bloc. */
function mergedFrontmatter(markdown: string): Map<string, string> | null {
  const blocks = frontmatterBlocks(markdown);
  if (blocks.length === 0) return null;
  const map = new Map<string, string>();
  for (const block of blocks) {
    for (const line of block.split(/\r?\n/)) {
      const km = line.match(/^([A-Za-z0-9_-]+):/);
      if (km === null || km[1] === undefined) continue;
      const v = parseFrontmatterValue(block, km[1]);
      if (v !== null) map.set(km[1], v);
    }
  }
  return map;
}

/** Valeur d'une clé de frontmatter (regex simple, même style que
 *  parseThemeKey) : clé en début de ligne, valeur nue ou entre guillemets.
 *  `null` si absente ou vide. */
function parseFrontmatterValue(fm: string, key: string): string | null {
  const m = fm.match(new RegExp(`^${key}:[ \\t]*(.*?)\\r?$`, "m"));
  if (m === null || m[1] === undefined) return null;
  let v = m[1].trim();
  if (
    (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
    (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
  ) {
    v = v.slice(1, -1);
  }
  return v.length > 0 ? v : null;
}

/** Booléen de frontmatter : YAML `true` OU chaîne "true"/"oui"/"yes"
 *  (metadata.lua normalise de la même manière côté LaTeX). */
function fmBool(fm: Map<string, string>, key: string): boolean {
  const v = fm.get(key);
  return v !== undefined && /^(true|oui|yes)$/i.test(v);
}

/** Couleur d'accent du frontmatter → hex CSS `#rrggbb` (3 chiffres
 *  étendus, `#` optionnel). Hex invalide → `null` (la valeur par défaut
 *  du thème s'applique, comme le `accent` supprimé de metadata.lua). */
export function normalizeAccentCss(value: string): string | null {
  const m = value.trim().match(/^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/);
  if (m === null || m[1] === undefined) return null;
  let hex = m[1];
  if (hex.length === 3) {
    hex = [...hex].map((c) => c + c).join("");
  }
  return `#${hex.toLowerCase()}`;
}

/** Échappe un texte pour une injection HTML (valeurs de frontmatter :
 *  contenu utilisateur, hostile attendu comme le reste du document). */
function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Texte brut d'un fragment HTML (pour le rightmark : on retire les
 *  balises et on décode les entités de base). */
function stripHtmlTags(fragment: string): string {
  return fragment
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .trim();
}

/**
 * Décore le HTML autonome produit par pandoc pour qu'il imite la page
 * PDF du thème (fancyhdr + page de garde + numérotation) :
 *   - `<div class="nb-runhead">` (titre à gauche, première section à
 *     droite — approximation de \rightmark, le HTML n'a pas de
 *     pagination) et `<div class="nb-runfoot">` (auteurs, version ·
 *     confidentialité, copyright) en premier/dernier enfant de <body> ;
 *   - `data-cover="on"` sur <body> + entêtes/pieds OMIS quand le
 *     frontmatter porte `titlepage:` (la page de garde n'a ni entête ni
 *     pied, \pagestyle{empty}) ;
 *   - classe `nb-numbered` sur <body> (`numbersections:`) ;
 *   - `<p class="institution">` réinjecté après la ligne d'auteur
 *     (le template pandoc HTML ignore cette clé, contrairement au .sty) ;
 *   - `<h2 id="toc-title">Contents</h2>` injecté devant le <nav> quand
 *     `toc:` est actif sans `toc-title:` (le PDF imprime \contentsname,
 *     le writer HTML n'émet que la liste) ;
 *   - petit logo dans l'entête courante (`logo-header:` résolu contre le
 *     manifeste du job, inliné en data URI — parité avec \tplHeaderLogo).
 * Sans frontmatter (ou sans `title:`), le HTML sort tel quel : l'aperçu
 * reste un document valide.
 *
 * `jobDir` / `uploadsDir` (optionnels) : répertoires du job — seuls les
 * `logo-header:` de type asset sont résolus (id ou relPath via le
 * manifeste, repli sur la copie depuis UPLOADS_DIR comme metadata.lua).
 */
export async function decoratePreviewHtml(
  htmlFile: string,
  markdown: string,
  jobDir?: string,
  uploadsDir?: string,
): Promise<void> {
  /* Frontmatter FUSIONNÉ : le frontmatter de l'app est composé (bloc de la
     Y.Map `meta` + bloc tapé dans le corps) — comme pandoc, toutes les clés
     sont lues sur la fusion, dernier bloc gagnant pour un scalaire. */
  const fm = mergedFrontmatter(markdown);
  if (fm === null) return;
  const html = await fsp.readFile(htmlFile, "utf8");
  const get = (key: string): string | null => fm.get(key) ?? null;

  const title = get("title");
  const cover = fmBool(fm, "titlepage");
  const numbered = fmBool(fm, "numbersections");

  /* Le CSS d'aperçu (inliné dans <head>) peut contenir la chaîne « <body> »
     dans ses commentaires : on ne travaille QUE sur la zone après </head>,
     où le vrai <body> pandoc se trouve. */
  const headEnd = html.indexOf("</head>");
  if (headEnd === -1) return;
  const cut = headEnd + "</head>".length;
  let rest = html.slice(cut);

  /*Attributs de <body> : data-cover + classe de numérotation. */
  const bodyMatch = rest.match(/^\s*<body([^>]*)>/);
  if (bodyMatch === null) return;
  let attrs = bodyMatch[1] ?? "";
  if (cover) attrs += ' data-cover="on"';
  if (numbered) {
    attrs =
      /class="([^"]*)"/.test(attrs)
        ? attrs.replace(/class="([^"]*)"/, (_m, c: string) => `class="${c} nb-numbered"`)
        : `${attrs} class="nb-numbered"`;
  }
  if (attrs !== (bodyMatch[1] ?? "")) {
    rest = rest.replace(/^\s*<body([^>]*)>/, (m) => `<body${attrs}>`);
  }

  /* Institution : le template pandoc HTML ne l'émet pas — on la réinjecte
     dans l'entête de titre, entre l'auteur et la date. */
  const institution = get("institution");
  if (institution !== null) {
    const authorP = rest.match(/<p class="author">[\s\S]*?<\/p>/);
    if (authorP !== null) {
      rest = rest.replace(
        authorP[0],
        `${authorP[0]}\n<p class="institution">${escapeHtmlText(institution)}</p>`,
      );
    }
  }

  /* Sommaire : le PDF imprime un titre (\contentsname) au-dessus de la
     liste ; le writer HTML n'émet que le <nav>. Sans `toc-title:`, on
     injecte le titre par défaut du writer LaTeX (« Contents »). */
  const tocOn = fmBool(fm, "toc");
  if (tocOn && get("toc-title") === null) {
    rest = rest.replace(/(<nav id="TOC")/, '<h2 id="toc-title">Contents</h2>\n$1');
  }

  /* Entêtes / pieds courants (omis sur une page de garde ; exigent un
     titre — sans lui, l'aperçu reste sobre). */
  if (!cover && title !== null) {
    const afterHeader = rest.split("</header>")[1] ?? rest;
    const heading = afterHeader.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/);
    const mark = heading !== null && heading[1] !== undefined ? stripHtmlTags(heading[1]) : "";

    const version = get("version");
    const confidentiality = get("confidentiality");
    const copyright = get("copyright");
    const metaLine1 =
      version !== null || confidentiality !== null
        ? [version, confidentiality].filter((v): v is string => v !== null).join(" · ")
        : null;
    const metaLines = [metaLine1, copyright].filter((v): v is string => v !== null);

    /* Logo d'en-tête (\tplHeaderLogo dans le PDF) : résolu contre le
       manifeste du job, inliné en data URI (CSP img-src data:). Valeur
       booléenne ou asset inconnu → pas de logo. */
    const logoValue = get("logo-header");
    let logoImg = "";
    if (logoValue !== null && jobDir !== undefined) {
      const dataUri = await resolveHeaderLogoDataUri(jobDir, uploadsDir, logoValue);
      if (dataUri !== null) {
        logoImg = `<img class="nb-runhead-logo" src="${dataUri}" alt="" />`;
      }
    }

    const author = get("author");
    const runhead =
      '<div class="nb-runhead" aria-hidden="true">' +
      `<span class="nb-runhead-title">${escapeHtmlText(title)}</span>` +
      '<span class="nb-runhead-right">' +
      (mark !== "" ? `<span class="nb-runhead-mark">${escapeHtmlText(mark)}</span>` : "") +
      logoImg +
      "</span>" +
      "</div>";
    const runfoot =
      '<div class="nb-runfoot" aria-hidden="true">' +
      `<span class="nb-runfoot-left">${author !== null ? escapeHtmlText(author) : ""}</span>` +
      `<span class="nb-runfoot-center">${metaLines.map(escapeHtmlText).join("<br>")}</span>` +
      '<span class="nb-runfoot-right"></span>' +
      "</div>";

    rest = rest.replace(/^\s*<body([^>]*)>/, (m) => `${m}${runhead}`);
    rest = rest.replace(/<\/body>/, `${runfoot}</body>`);
  }

  await fsp.writeFile(htmlFile, html.slice(0, cut) + rest, "utf8");
}

/** Filtres supplémentaires du thème (<themeDir>/filters/*.lua, triés) :
 *  appliqués après les filtres globaux, avant safety.lua (§6). */
function themeFilterArgs(themeDir: string): string[] {
  const dir = path.join(themeDir, "filters");
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".lua")).sort();
  } catch {
    return [];
  }
  return names.map((f) => `--lua-filter=${path.join(dir, f)}`);
}

/* ------------------------------------------------------------------ */
/* Exécution de processus (hard-kill SIGKILL au-delà du timeout)       */
/* ------------------------------------------------------------------ */

export interface RunOpts {
  cwd?: string;
  env?: Record<string, string>;
  /** Hard-kill (SIGKILL) au-delà de ce délai, en ms. */
  timeoutMs?: number;
  /** Taille maximale conservée par flux de sortie (défaut 64 Ki). */
  maxTailBytes?: number;
}

export interface RunResult {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

export function runCaptured(bin: string, args: readonly string[], opts: RunOpts = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const maxTail = opts.maxTailBytes ?? 64 * 1024;
    let child;
    try {
      child = spawn(bin, [...args], {
        cwd: opts.cwd,
        env: { ...process.env, ...(opts.env ?? {}) } as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
      if (stdout.length > maxTail * 2) stdout = stdout.slice(-maxTail);
    });
    child.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
      if (stderr.length > maxTail * 2) stderr = stderr.slice(-maxTail);
    });
    let timedOut = false;
    const timer =
      opts.timeoutMs !== undefined && opts.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, opts.timeoutMs)
        : null;
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: code ?? (signal ? 128 : 1),
        timedOut,
        stdout,
        stderr,
      });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Engine LaTeX : abstraction binaire / conteneur podman               */
/* ------------------------------------------------------------------ */

export interface EngineCompileRequest {
  /** Répertoire de tâche (contient output.tex). */
  jobDir: string;
  /** Dossier du thème PDF (<styleDir>/themes/<slug>/ : template-style.sty
    *  du thème sélectionné), monté en lecture seule. */
  themeDir: string;
  /** Chemin absolu du fichier .tex à compiler (dans jobDir). */
  texFile: string;
  maxPasses: number;
  timeoutMs: number;
}

export interface EngineRunResult {
  engineKind: "binary" | "podman";
  /** Nombre de passes réellement effectuées. */
  passes: number;
  /** Code de sortie de la dernière passe. */
  exitCode: number;
  timedOut: boolean;
  /** true si le journal réclame encore une passe après maxPasses. */
  unstable: boolean;
  /** 40 dernières lignes du .log (sanitisées côté appelant). */
  logTail: string;
}

export interface LatexEngine {
  readonly kind: "binary" | "podman";
  compile(req: EngineCompileRequest): Promise<EngineRunResult>;
}

function whichBin(bin: string): string | null {
  if (bin.includes(path.sep)) {
    try {
      fs.statSync(bin);
      return bin;
    } catch {
      return null;
    }
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, bin);
    try {
      fs.statSync(full);
      return full;
    } catch {
      /* suivant */
    }
  }
  return null;
}

/** Citation POSIX simple (chemins éventuellement espaces). */
function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function tailLines(file: string, n: number): Promise<string> {
  const content = await readTextIfExists(file);
  if (content === null) return "";
  const lines = content.split("\n");
  return lines.slice(-n).join("\n");
}

/** Le .log réclime-t-il une passe supplémentaire ?
 *  On teste les vrais messages de relance :
 *    « LaTeX Warning: Label(s) may have changed. Rerun … »
 *    « Package hyperref Warning: Rerun to get /PageLabels entry. »
 *    « Package bookmark Warning: Rerun to get bookmarks sorted. »
 *  Un simple /Rerun/ est un faux positif : le bandeau du paquet
 *  rerunfilecheck contient « Rerun checks for auxiliary files ». */
const RERUN_RE = /Rerun to |may have changed/;

async function logWantsRerun(logFile: string): Promise<boolean> {
  const log = await readTextIfExists(logFile);
  return log !== null && RERUN_RE.test(log);
}

/** pageCount lu dans le .log de xelatex (« Output written on X (N page[s], …) ») :
 *  utilitaire léger, sans dépendance externe (contrat §4.5). */
export async function pageCountFromLatexLog(logFile: string): Promise<number | null> {
  const log = await readTextIfExists(logFile);
  if (log === null) return null;
  const m = log.match(/Output written on .+? \((\d+) pages?\b/s);
  return m !== null ? Number(m[1]) : null;
}

const XELATEX_ARGS = ["-interaction=nonstopmode", "-no-shell-escape"];

/** Engine : binaire xelatex sur le PATH (config système + OPENIN_ANY/OPENOUT_ANY). */
class BinaryEngine implements LatexEngine {
  readonly kind = "binary" as const;
  constructor(private readonly bin: string) {}

  async compile(req: EngineCompileRequest): Promise<EngineRunResult> {
    const logFile = path.join(req.jobDir, `${path.basename(req.texFile, ".tex")}.log`);
    const env: Record<string, string> = {
      HOME: req.jobDir,
      TMPDIR: req.jobDir,
      OPENIN_ANY: "p",
      OPENOUT_ANY: "p",
      TEXINPUTS: `${req.themeDir}:`,
    };
    let passes = 0;
    let exitCode = 0;
    let timedOut = false;
    while (passes < req.maxPasses) {
      const run = await runCaptured(this.bin, [...XELATEX_ARGS, req.texFile], {
        cwd: req.jobDir,
        env,
        timeoutMs: req.timeoutMs,
      });
      passes += 1;
      exitCode = run.exitCode;
      timedOut = run.timedOut;
      if (timedOut || exitCode !== 0) break;
      if (!(await logWantsRerun(logFile))) break;
    }
    const unstable = passes >= req.maxPasses && (await logWantsRerun(logFile));
    return {
      engineKind: this.kind,
      passes,
      exitCode,
      timedOut,
      unstable,
      logTail: await tailLines(logFile, 40),
    };
  }
}

/**
 * Engine : conteneur podman (TeX Live épinglé). C'est le chemin de
 * production : le code rejouera tel quel dans le conteneur worker.
 *
 * Particularités vérifiées empiriquement (TeX Live 2026, podman rootless) :
 * - kpathsea ne fusionne PAS plusieurs texmf.cnf (seul le premier trouvé
 *   dans TEXMFCNF est lu) : on écrit donc, par tâche, un TEXMFCNF fusionné
 *   = texmf.cnf de l'image + fragment du worker (openin_any/openout_any) ;
 * - `-interaction-mode=` n'existe pas dans xetex TL2026 : `-interaction=` ;
 * - openin_any=p ne bloque pas les recherches kpathsea hors cwd
 *   (STYLE_DIR monté séparément fonctionne) ;
 * - toutes les passes tiennent dans UN seul `podman run` (démarrage unique) ;
 * - la première passe xelatex d'un conteneur froid reconstruit le cache
 *   fontconfig (~3,6 s) : on monte un volume persistant sur
 *   /var/cache/fontconfig pour que les jobs suivants le réutilisent
 *   (mesure : 4,1 s -> 0,5 s ; cf. REPORT-phase1.md).
 */
class PodmanEngine implements LatexEngine {
  readonly kind = "podman" as const;
  private baseCnf: string | null = null;

  constructor(
    private readonly podmanBin: string,
    private readonly image: string,
    private readonly texmfCnfFile: string,
    private readonly fontconfigVolume: string,
  ) {}

  /** texmf.cnf de l'image (mis en cache : une seule paire de runs par processus). */
  private async mergedBaseCnf(): Promise<string | null> {
    if (this.baseCnf !== null) return this.baseCnf;
    const probe = await runCaptured(
      this.podmanBin,
      ["run", "--rm", "--network=none", this.image, "sh", "-c", "kpsewhich -var-value TEXMFDIST"],
      { timeoutMs: 120_000 },
    );
    if (probe.exitCode !== 0) return null;
    const dist = probe.stdout.trim();
    if (dist.length === 0) return null;
    const cat = await runCaptured(
      this.podmanBin,
      ["run", "--rm", "--network=none", this.image, "cat", path.posix.join(dist, "web2c", "texmf.cnf")],
      { timeoutMs: 120_000 },
    );
    if (cat.exitCode !== 0) return null;
    this.baseCnf = cat.stdout;
    return this.baseCnf;
  }

  async compile(req: EngineCompileRequest): Promise<EngineRunResult> {
    const logFile = path.join(req.jobDir, `${path.basename(req.texFile, ".tex")}.log`);

    // TEXMFCNF fusionné (image + fragment worker).
    const base = await this.mergedBaseCnf();
    const fragment = (await readTextIfExists(this.texmfCnfFile)) ?? "";
    const cnfDir = path.join(req.jobDir, "texmf-config");
    await fsp.mkdir(cnfDir, { recursive: true });
    await fsp.writeFile(path.join(cnfDir, "texmf.cnf"), `${base ?? ""}\n${fragment}\n`, "utf8");

    // Script : passes xelatex conditionnelles (relance si le .log réclame),
    // dans un seul démarrage de conteneur.
    const tex = shq(req.texFile);
    const log = shq(logFile);
    // Critères de relance : même heuristique que logWantsRerun côté TS
    // (pas de /Rerun/ nu, à cause du bandeau rerunfilecheck).
    const lines: string[] = ["p=1", `xelatex ${XELATEX_ARGS.join(" ")} ${tex}`, "rc=$?"];
    for (let i = 2; i <= req.maxPasses; i++) {
      lines.push(
        `if [ $rc -eq 0 ] && grep -q -e 'Rerun to ' -e 'may have changed' ${log}; then p=${i}; xelatex ${XELATEX_ARGS.join(" ")} ${tex}; rc=$?; fi`,
      );
    }
    lines.push(`echo NOTEBOOK_PASSES=$p`, "exit $rc");

    const args = [
      "run",
      "--rm",
      "--network=none",
      "-w",
      req.jobDir,
      "-v",
      `${req.jobDir}:${req.jobDir}`,
      "-v",
      `${req.themeDir}:${req.themeDir}:ro`,
      "-v",
      `${this.fontconfigVolume}:/var/cache/fontconfig`,
      "-e",
      `HOME=${req.jobDir}`,
      "-e",
      `TMPDIR=${req.jobDir}`,
      "-e",
      `TEXMFCNF=${cnfDir}`,
      "-e",
      `TEXINPUTS=${req.themeDir}:${req.jobDir}:`,
      this.image,
      "sh",
      "-c",
      lines.join("\n"),
    ];

    const run = await runCaptured(this.podmanBin, args, { timeoutMs: req.timeoutMs });
    const m = run.stdout.match(/NOTEBOOK_PASSES=(\d+)/);
    const passes = m !== null ? Number(m[1]) : 0;
    const unstable =
      !run.timedOut && run.exitCode === 0 && passes >= req.maxPasses && (await logWantsRerun(logFile));
    return {
      engineKind: this.kind,
      passes,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      unstable,
      logTail: await tailLines(logFile, 40),
    };
  }
}

/**
 * Détection automatique : binaire xelatex sur le PATH s'il existe, sinon
 * conteneur podman (image vérifiée). `LATEX_ENGINE=binary|podman` force.
 */
export async function detectEngine(env: WorkerEnv): Promise<LatexEngine> {
  if (env.latexEngine === "binary" || env.latexEngine === "auto") {
    const bin = whichBin("xelatex");
    if (bin !== null) return new BinaryEngine(bin);
    if (env.latexEngine === "binary") {
      throw new Error("xelatex introuvable sur le PATH (LATEX_ENGINE=binary)");
    }
  }
  const podman = whichBin(env.podmanBin);
  if (podman === null) {
    throw new Error(`podman introuvable (${env.podmanBin}) — ni binaire xelatex ni conteneur`);
  }
  const exists = await runCaptured(podman, ["image", "exists", env.podmanImage], { timeoutMs: 60_000 });
  if (exists.exitCode !== 0) {
    throw new Error(`image podman ${env.podmanImage} absente — « podman pull ${env.podmanImage} »`);
  }
  return new PodmanEngine(podman, env.podmanImage, env.texmfCnf, env.fontconfigVolume);
}

/* ------------------------------------------------------------------ */
/* Sanitisation des erreurs (contrat §8)                               */
/* ------------------------------------------------------------------ */

function scrubPaths(env: WorkerEnv, jobDir: string, themeDir: string): string[] {
  return [
    jobDir,
    env.tmpDir,
    env.resultsDir,
    env.uploadsDir,
    themeDir,
    env.styleDir,
    env.filtersDir,
    workerRoot,
    os.homedir(),
  ];
}

/**
 * Sanitise un message d'erreur : repli des chemins absolus connus,
 * aplatissement des blancs, troncature à 500 octets (limite UTF-8),
 * échappement HTML (rejoué tel quel dans l'UI et les logs).
 */
export function sanitizeError(msg: string, paths: readonly string[]): string {
  let s = String(msg).replace(/\s+/g, " ").trim();
  for (const p of paths) {
    if (p.length > 0) s = s.split(p).join("[chemin]");
  }
  const buf = Buffer.from(s, "utf8");
  if (buf.length > 500) s = buf.subarray(0, 500).toString("utf8");
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function lastLines(text: string, n: number): string {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  return lines.slice(-n).join(" | ");
}

/* ------------------------------------------------------------------ */
/* Préparation des assets (§4.1)                                       */
/* ------------------------------------------------------------------ */

interface ManifestEntry {
  file: string;
  /** Chemin relatif à UPLOADS_DIR (source de l'asset ; lu par metadata.lua
   *  pour la résolution logo/logo-header du frontmatter). */
  relPath: string;
  mime: string;
  size: number;
  present: boolean;
  reason?: string;
}

function luaString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Identifiants `asset:<id>` référencés dans le markdown, ordre de première occurrence. */
export function referencedAssetIds(markdown: string): string[] {
  const ids: string[] = [];
  const re = /asset:([A-Za-z0-9._-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const id = m[1];
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Copie chaque asset du manifeste du job depuis UPLOADS_DIR vers
 * jobDir/assets/, vérifie présence/taille/empreinte optionnelle et les
 * bornes (§8 : 5 MiB par image, MAX_IMAGES_PER_DOC au total), puis écrit
 * le manifeste Lua lu par filters/assets.lua.
 */
async function prepareAssets(job: RenderJob, env: WorkerEnv, jobDir: string): Promise<void> {
  const referenced = referencedAssetIds(job.markdown);
  const capped = new Set(referenced.slice(MAX_IMAGES_PER_DOC));
  const manifest: Record<string, ManifestEntry> = {};

  for (const entry of job.assets) {
    const safeId = entry.id.replace(/[^A-Za-z0-9._-]/g, "_");
    const ext = path.extname(entry.relPath);
    const relFile = `assets/${safeId}${ext}`;
    const src = path.join(env.uploadsDir, entry.relPath);
    const dest = path.join(jobDir, relFile);

    let present = true;
    let reason: string | undefined;
    let size = entry.byteSize;

    try {
      const st = await fsp.stat(src);
      size = st.size;
      if (!capped.has(entry.id) && referenced.includes(entry.id)) {
        if (st.size > MAX_IMAGE_BYTES) {
          present = false;
          reason = `taille ${st.size} o > ${MAX_IMAGE_BYTES} o`;
        } else if (entry.byteSize >= 0 && st.size !== entry.byteSize) {
          // empreinte optionnelle : on vérifie la taille déclarée
          present = false;
          reason = `taille ${st.size} o ≠ déclarée ${entry.byteSize} o`;
        } else {
          await fsp.copyFile(src, dest);
        }
      } else if (referenced.includes(entry.id)) {
        present = false;
        reason = "nombre d'images dépassé";
      }
    } catch {
      present = false;
      reason = "introuvable";
    }

    manifest[entry.id] = { file: relFile, relPath: entry.relPath, mime: entry.mime, size, present, reason };
  }

  const lines: string[] = ["-- généré par render.ts (assets du job)", "return {"];
  for (const [id, e] of Object.entries(manifest)) {
    lines.push(
      `  [${luaString(id)}] = { file = ${luaString(e.file)}, relPath = ${luaString(e.relPath)}, mime = ${luaString(e.mime)}, size = ${e.size}, present = ${e.present ? "true" : "false"} },`,
    );
  }
  lines.push("}");
  await fsp.writeFile(path.join(jobDir, "assets-manifest.lua"), `${lines.join("\n")}\n`, "utf8");
}

/* ------------------------------------------------------------------ */
/* Construction des arguments pandoc (§5)                              */
/* ------------------------------------------------------------------ */

function buildPandocArgs(
  job: RenderJob,
  env: WorkerEnv,
  jobDir: string,
  inputPath: string,
  themeDir: string,
): string[] {
  // Ordre d'application §6 : table, admonition (syntaxe du contrat),
  // callouts (syntaxe native du template + codebox + tableaux colorés),
  // assets, metadata (frontmatter : accent, logos, booléens, \today),
  // codealias, filtres supplémentaires du thème (<themeDir>/filters/*.lua),
  // safety EN DERNIER.
  const globalFilters = [
    "table.lua",
    "admonition.lua",
    "callouts.lua",
    "assets.lua",
    "metadata.lua",
    "codealias.lua",
  ].map((f) => `--lua-filter=${path.join(env.filtersDir, f)}`);
  const filters = [
    ...globalFilters,
    ...themeFilterArgs(themeDir),
    // safety EN DERNIER : il nettoie ce qui subsiste (§6).
    `--lua-filter=${path.join(env.filtersDir, "safety.lua")}`,
  ];
  const common = [
    "--sandbox",
    "--from=markdown-raw_tex-raw_attribute",
    ...filters,
    // Le dossier du thème résout template-style.sty ; styleDir reste en
    // ressource-path (compatibilité : toute référence partagée).
    `--resource-path=${jobDir}:${themeDir}:${env.styleDir}`,
  ];
  if (job.format === "html") {
    // `toc:` du frontmatter : le writer HTML de pandoc 3.14 IGNORE la
    // metadata (contrairement au writer LaTeX) — d'où le drapeau explicite,
    // sinon la table des matières du PDF n'a pas d'équivalent.
    const fm = mergedFrontmatter(job.markdown);
    const tocOn = fm !== null && fmBool(fm, "toc");
    return [
      ...common,
      "-t",
      "html",
      "--standalone",
      ...(tocOn ? ["--table-of-contents"] : []),
      // NB : --embed-resources est INOPÉRANT sous --sandbox (pandoc 3.14 :
      // « Could not fetch resource », vérifié empiriquement) — l'inlining
      // des images `assets/...` se fait côté TS (inlineHtmlAssets).
      // NB : -H (option courte) n'accepte pas la syntaxe `=` : argument séparé.
      "-H",
      path.join(jobDir, "header-preview.html"),
      "-o",
      path.join(jobDir, "output.html"),
      inputPath,
    ];
  }
  return [
    ...common,
    "-t",
    "latex",
    // Template PDF du thème sélectionné (registre worker/style/themes/ ;
    // thème `default` = squelette Erinnom/pdf-template) : charge le
    // template-style.sty du thème (résolu via TEXINPUTS/--resource-path) ;
    // --highlight-style=tango : jeu de couleurs documenté par le template.
    `--template=${path.join(themeDir, "template.latex")}`,
    "--highlight-style=tango",
    "-o",
    path.join(jobDir, "output.tex"),
    inputPath,
  ];
}

async function readHead(file: string, n: number): Promise<string> {
  const fh = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fh.close();
  }
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

/**
 * Rend le HTML autonome : remplace chaque `src="assets/<fichier>"` par
 * un data URI lu dans jobDir/assets/. Remplace --embed-resources,
 * inopérant sous --sandbox (cf. buildPandocArgs). Les fichiers absents
 * laissent le src tel quel (assets.lua ne génère que des références
 * résolues depuis le manifeste).
 */
async function inlineHtmlAssets(jobDir: string, htmlFile: string): Promise<void> {
  const html = await fsp.readFile(htmlFile, "utf8");
  const re = /src="assets\/([^"]+)"/g;
  const names = new Set<string>();
  for (const m of html.matchAll(re)) {
    if (m[1] !== undefined) names.add(m[1]);
  }
  if (names.size === 0) return;
  const dataUris = new Map<string, string>();
  for (const name of names) {
    const file = path.join(jobDir, "assets", name);
    try {
      const buf = await fsp.readFile(file);
      const mime = MIME_BY_EXT[path.extname(name).toLowerCase()] ?? "application/octet-stream";
      dataUris.set(name, `data:${mime};base64,${buf.toString("base64")}`);
    } catch {
      // absent : on laisse le src relatif
    }
  }
  const out = html.replace(re, (full, name: string) => {
    const uri = dataUris.get(name);
    return uri !== undefined ? `src="${uri}"` : full;
  });
  await fsp.writeFile(htmlFile, out, "utf8");
}

/**
 * Résout la valeur `logo-header` (ID d'asset ou relPath) en data URI pour
 * l'entête courante de l'aperçu rapide — même résolution que le
 * `logo_action` de metadata.lua : entrée du manifeste du job (id OU
 * relPath, `present: true`) ; fichier déjà copié dans jobDir/assets,
 * sinon copie depuis UPLOADS_DIR (taille plafonnée). Valeur booléenne,
 * asset inconnu ou fichier illisible → `null` (pas de logo, comme le
 * repli booléen du filtre Lua).
 */
async function resolveHeaderLogoDataUri(
  jobDir: string,
  uploadsDir: string | undefined,
  value: string,
): Promise<string | null> {
  const toDataUri = async (file: string, mime: string | undefined): Promise<string | null> => {
    const m = mime ?? MIME_BY_EXT[path.extname(file).toLowerCase()];
    if (m === undefined) return null;
    try {
      const buf = await fsp.readFile(file);
      return `data:${m};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  };

  /* 1. Manifeste du job : entrée dont l'id OU le relPath vaut `value`. */
  try {
    const manifest = await fsp.readFile(path.join(jobDir, "assets-manifest.lua"), "utf8");
    const re = /^\s*\["((?:[^"\\]|\\.)*)"\]\s*=\s*\{([^\n]*)\},?\s*$/gm;
    for (const m of manifest.matchAll(re)) {
      const id = (m[1] ?? "").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      const body = m[2] ?? "";
      if (!/present = true/.test(body)) continue;
      const file = body.match(/file = "([^"]*)"/)?.[1];
      const relPath = body.match(/relPath = "([^"]*)"/)?.[1];
      if (file === undefined) continue;
      if (id !== value && relPath !== value) continue;
      const dest = path.join(jobDir, file);
      const mime = body.match(/mime = "([^"]*)"/)?.[1];
      if (fs.existsSync(dest)) {
        const uri = await toDataUri(dest, mime);
        if (uri !== null) return uri;
      }
      /* 2. Repli à la metadata.lua : UPLOADS_DIR/<relPath> → jobDir/assets. */
      if (uploadsDir === undefined || relPath === undefined) return null;
      const src = path.join(uploadsDir, relPath);
      let size: number;
      try {
        size = (await fsp.stat(src)).size;
      } catch {
        return null;
      }
      if (size > MAX_IMAGE_BYTES) return null;
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.copyFile(src, dest);
      return await toDataUri(dest, mime);
    }
  } catch {
    // manifeste absent : repli sur les chemins directs ci-dessous
  }

  /* 3. Chemins directs (valeur déjà relative à jobDir). */
  for (const cand of [path.join(jobDir, value), path.join(jobDir, "assets", value)]) {
    try {
      const uri = await toDataUri(cand, undefined);
      if (uri !== null) return uri;
    } catch {
      // suivant
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Pipeline                                                            */
/* ------------------------------------------------------------------ */

export interface RenderOptions {
  env: WorkerEnv;
  /** Engine pré-détecté (réutilisé entre les runs d'une même session). */
  engine?: LatexEngine;
  /** Conserve le répertoire de tâche (debug/tests). */
  keepTmp?: boolean;
  /** Destination des rendus (défaut : env.resultsDir). */
  resultsDir?: string;
}

/**
 * Exécute un RenderJob complet et retourne le RenderResult du contrat §3.
 * N'écrit jamais en base, ne connaît aucun secret, nettoie toujours.
 */
export async function renderJob(job: RenderJob, opts: RenderOptions): Promise<RenderResult> {
  const t0 = performance.now();
  const timings: RenderTimings = { prepare: 0, pandoc: 0, latex: 0, total: 0 };
  const env = opts.env;
  const resultsDir = opts.resultsDir ?? env.resultsDir;
  const jobDir = path.join(env.tmpDir, job.jobId);
  const inputPath = path.join(jobDir, "input.md");
  // Registre de thèmes (§5/§6) : clé frontmatter `theme:` → dossier
  // <styleDir>/themes/<slug>/ ; absente ou inconnue → `default`.
  const themeDir = path.join(env.styleDir, THEMES_SUBDIR, resolveThemeSlug(job.markdown, env.styleDir));
  const scrub = scrubPaths(env, jobDir, themeDir);

  const fail = (kind: ErrorKind, msg: string): RenderResult => ({
    jobId: job.jobId,
    status: "failed",
    resultPath: null,
    outputBytes: null,
    pageCount: null,
    timingsMs: { ...timings, total: performance.now() - t0 },
    error: sanitizeError(msg, scrub),
    errorKind: kind,
  });

  try {
    /* §8 : taille d'entrée — échec immédiat. */
    const inputBytes = Buffer.byteLength(job.markdown, "utf8");
    if (inputBytes > job.limits.maxInputBytes) {
      return fail("limits", `markdown ${inputBytes} o > maxInputBytes ${job.limits.maxInputBytes} o`);
    }

    /* 1. Préparation. */
    const tPrepare = performance.now();
    await fsp.mkdir(path.join(jobDir, "assets"), { recursive: true });
    await fsp.mkdir(resultsDir, { recursive: true });
    await fsp.writeFile(inputPath, job.markdown, "utf8");
    await prepareAssets(job, env, jobDir);
    // En-tête HTML : CSS d'aperçu inliné dans le <head> (HTML autonome) +
    // surcharge `accent:` du frontmatter (recolorisation Glacis, comme le
    // \definecolor{accent} du PDF — hex invalide → valeur du thème).
    let previewCss = await fsp.readFile(path.join(env.styleDir, "preview.css"), "utf8");
    const fmMap = mergedFrontmatter(job.markdown);
    const accentKey = fmMap !== null ? (fmMap.get("accent") ?? null) : null;
    const accentCss = accentKey !== null ? normalizeAccentCss(accentKey) : null;
    if (accentCss !== null) {
      previewCss += `\n:root { --nb-accent: ${accentCss}; }\n`;
    }
    await fsp.writeFile(path.join(jobDir, "header-preview.html"), `<style>\n${previewCss}\n</style>\n`, "utf8");
    timings.prepare = performance.now() - tPrepare;

    /* Deadline global : hard-kill au-delà de limits.timeoutMs (§5, §8). */
    const deadline = t0 + job.limits.timeoutMs;
    const remaining = (): number => Math.max(1_000, Math.round(deadline - performance.now()));

    /* 2-3. Pandoc (filtres Lua §6 compris dans le processus pandoc).
     * UPLOADS_DIR est transmis explicitement : metadata.lua en a besoin pour
     * résoudre/copier les logos référencés par le frontmatter (le filtre ne
     * dépend pas de l'environnement hérité du processus worker). */
    const tPandoc = performance.now();
    const pandocRun = await runCaptured(
      env.pandocBin,
      buildPandocArgs(job, env, jobDir, inputPath, themeDir),
      {
        cwd: jobDir,
        env: { UPLOADS_DIR: env.uploadsDir },
        timeoutMs: remaining(),
      },
    );
    timings.pandoc = performance.now() - tPandoc;
    if (pandocRun.timedOut) {
      return fail("timeout", `pandoc : dépassement de ${job.limits.timeoutMs} ms`);
    }
    if (pandocRun.exitCode !== 0) {
      return fail("pandoc", `pandoc exit ${pandocRun.exitCode} : ${lastLines(pandocRun.stderr, 10)}`);
    }

    let resultFile: string;
    let pageCount: number | null = null;

    if (job.format === "pdf") {
      /* 4. XeLaTeX (engine abstrait, jusqu'à LATEX_MAX_PASSES passes). */
      const engine = opts.engine ?? (await detectEngine(env));
      const tLatex = performance.now();
      const texFile = path.join(jobDir, "output.tex");
      const eng = await engine.compile({
        jobDir,
        themeDir,
        texFile,
        maxPasses: LATEX_MAX_PASSES,
        timeoutMs: remaining(),
      });
      timings.latex = performance.now() - tLatex;
      if (eng.timedOut) {
        return fail("timeout", `xelatex (${eng.engineKind}) : dépassement de ${job.limits.timeoutMs} ms`);
      }
      if (eng.exitCode !== 0) {
        return fail("latex", `xelatex exit ${eng.exitCode} après ${eng.passes} passe(s) : ${eng.logTail}`);
      }
      if (eng.unstable) {
        return fail("latex", `références non stabilisées après ${LATEX_MAX_PASSES} passes`);
      }
      resultFile = path.join(jobDir, "output.pdf");
      const head = await readHead(resultFile, 8).catch(() => "");
      if (!head.startsWith("%PDF")) {
        return fail("latex", "sortie sans signature %PDF");
      }
      pageCount = await pageCountFromLatexLog(path.join(jobDir, "output.log"));
      if (pageCount !== null && pageCount > job.limits.maxPages) {
        return fail("limits", `pageCount ${pageCount} > maxPages ${job.limits.maxPages}`);
      }
    } else {
      resultFile = path.join(jobDir, "output.html");
      await inlineHtmlAssets(jobDir, resultFile);
      await decoratePreviewHtml(resultFile, job.markdown, jobDir, env.uploadsDir);
    }

    /* 5. Post-traitement : validation + déplacement vers RESULTS_DIR. */
    const stat = await fsp.stat(resultFile);
    if (stat.size === 0) {
      return fail("internal", "sortie vide");
    }
    if (stat.size > job.limits.maxOutputBytes) {
      return fail("limits", `sortie ${stat.size} o > maxOutputBytes ${job.limits.maxOutputBytes} o`);
    }
    const ext = job.format === "pdf" ? "pdf" : "html";
    const resultName = `${job.jobId}.${ext}`;
    const dest = path.join(resultsDir, resultName);
    try {
      await fsp.rename(resultFile, dest);
    } catch {
      await fsp.copyFile(resultFile, dest);
      await fsp.unlink(resultFile).catch(() => undefined);
    }

    /* 7. Retour. */
    return {
      jobId: job.jobId,
      status: "done",
      resultPath: resultName,
      outputBytes: stat.size,
      pageCount: job.format === "pdf" ? pageCount : null,
      timingsMs: { ...timings, total: performance.now() - t0 },
      error: null,
      errorKind: null,
    };
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : String(err));
  } finally {
    /* 6. Nettoyage : toujours, même en cas d'erreur. */
    if (!opts.keepTmp) {
      await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Utilitaires exportés (CLI + tests)                                  */
/* ------------------------------------------------------------------ */

/** SHA-256 hex d'une chaîne (sourceHash du contrat §2). */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}