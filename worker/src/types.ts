/**
 * types.ts — miroir TypeScript strict de contracts/render-job.md (§2 RenderJob, §3 RenderResult).
 *
 * Validateur : gardes manuelles (pas de zod côté worker — voir REPORT-phase1.md).
 * Ce module ne dépend de rien : il doit rester chargeable dans le conteneur worker.
 */

export type RenderFormat = "pdf" | "html";

export type ErrorKind = "timeout" | "pandoc" | "latex" | "limits" | "internal";

export interface AssetManifestEntry {
  /** Identifiant de l'asset (référencé dans le markdown par `asset:<id>`). */
  id: string;
  /** Chemin relatif à UPLOADS_DIR (lecture seule côté worker). */
  relPath: string;
  mime: string;
  byteSize: number;
}

export interface RequestedBy {
  kind: "user" | "guest";
  id?: string;
  shareId?: string;
}

export interface RenderLimits {
  timeoutMs: number;
  maxInputBytes: number;
  maxPages: number;
  maxOutputBytes: number;
}

export interface RenderJob {
  /** ◈ uuid, corrélation avec render_jobs.id. */
  jobId: string;
  /** ◈ uuid du document. */
  documentId: string;
  /** ◈ cible de rendu. */
  format: RenderFormat;
  /** 1 = aperçu HTML (haute), 2 = PDF fidèle (BullMQ : priorité basse d'abord). */
  priority?: number;
  /** ◈ source markdown courante (≤ maxInputBytes). */
  markdown: string;
  /** ◈ SHA-256 hex de `markdown` (anti-double-rendu). */
  sourceHash: string;
  /** Manifeste des images référencées (peut être vide). */
  assets: AssetManifestEntry[];
  requestedBy?: RequestedBy | null;
  limits: RenderLimits;
  createdAt?: string;
}

export interface RenderTimings {
  /** Mise en place du répertoire + copie des assets (ms). */
  prepare: number;
  /** pandoc (→ latex ou → html), filtres inclus (ms). */
  pandoc: number;
  /** xelatex, toutes passes, PDF uniquement (0 sinon) (ms). */
  latex: number;
  /** Pipeline complet (ms). */
  total: number;
}

export interface RenderResult {
  /** ◈ */
  jobId: string;
  /** ◈ */
  status: "done" | "failed";
  /** Nom nu dans RESULTS_DIR (jamais un chemin absolu), null si failed. */
  resultPath: string | null;
  outputBytes: number | null;
  /** PDF uniquement, null sinon. */
  pageCount: number | null;
  /** ◈ */
  timingsMs: RenderTimings;
  /** Message court sanitisé (≤ 500 o), null si done. */
  error: string | null;
  errorKind: ErrorKind | null;
}

/** Limites par défaut du contrat (§2, exemple de payload). */
export const DEFAULT_LIMITS: RenderLimits = Object.freeze({
  timeoutMs: 120_000,
  maxInputBytes: 2 * 1024 * 1024,
  maxPages: 400,
  maxOutputBytes: 64 * 1024 * 1024,
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isNonEmptyString(x: unknown): x is string {
  return typeof x === "string" && x.length > 0;
}

function isPositiveInt(x: unknown): x is number {
  return typeof x === "number" && Number.isInteger(x) && x > 0;
}

export function isRenderFormat(x: unknown): x is RenderFormat {
  return x === "pdf" || x === "html";
}

export function isErrorKind(x: unknown): x is ErrorKind {
  return x === "timeout" || x === "pandoc" || x === "latex" || x === "limits" || x === "internal";
}

function isAssetEntry(x: unknown): x is AssetManifestEntry {
  return (
    isObject(x) &&
    isNonEmptyString(x["id"]) &&
    isNonEmptyString(x["relPath"]) &&
    typeof x["mime"] === "string" &&
    typeof x["byteSize"] === "number" &&
    Number.isInteger(x["byteSize"]) &&
    x["byteSize"] >= 0
  );
}

function isLimits(x: unknown): x is RenderLimits {
  return (
    isObject(x) &&
    isPositiveInt(x["timeoutMs"]) &&
    isPositiveInt(x["maxInputBytes"]) &&
    isPositiveInt(x["maxPages"]) &&
    isPositiveInt(x["maxOutputBytes"])
  );
}

function isRequestedBy(x: unknown): boolean {
  if (x === null || x === undefined) return true;
  if (!isObject(x)) return false;
  if (x["kind"] === "user") return isNonEmptyString(x["id"]);
  if (x["kind"] === "guest") return isNonEmptyString(x["shareId"]);
  return false;
}

/**
 * Garde stricte d'un payload RenderJob (contrat §2).
 * Renvoie le premier chemin de validation en cas d'échec (pour message d'erreur).
 */
export function validateRenderJob(x: unknown): { ok: true; job: RenderJob } | { ok: false; reason: string } {
  if (!isObject(x)) return { ok: false, reason: "payload n'est pas un objet" };
  if (!isNonEmptyString(x["jobId"]) || !UUID_RE.test(x["jobId"])) return { ok: false, reason: "jobId manquant ou non-uuid" };
  if (!isNonEmptyString(x["documentId"]) || !UUID_RE.test(x["documentId"])) return { ok: false, reason: "documentId manquant ou non-uuid" };
  if (!isRenderFormat(x["format"])) return { ok: false, reason: "format invalide (attendu 'pdf' | 'html')" };
  if (x["priority"] !== undefined && !(typeof x["priority"] === "number" && Number.isInteger(x["priority"]))) {
    return { ok: false, reason: "priority doit être un entier" };
  }
  if (typeof x["markdown"] !== "string") return { ok: false, reason: "markdown manquant" };
  if (!isNonEmptyString(x["sourceHash"]) || !SHA256_RE.test(x["sourceHash"])) return { ok: false, reason: "sourceHash manquant ou non sha256" };
  if (!Array.isArray(x["assets"]) || !x["assets"].every(isAssetEntry)) return { ok: false, reason: "assets invalide" };
  if (!isRequestedBy(x["requestedBy"])) return { ok: false, reason: "requestedBy invalide" };
  if (!isLimits(x["limits"])) return { ok: false, reason: "limits invalide" };
  if (x["createdAt"] !== undefined && typeof x["createdAt"] !== "string") return { ok: false, reason: "createdAt invalide" };
  return { ok: true, job: x as unknown as RenderJob };
}

function isTimings(x: unknown): x is RenderTimings {
  return (
    isObject(x) &&
    typeof x["prepare"] === "number" &&
    typeof x["pandoc"] === "number" &&
    typeof x["latex"] === "number" &&
    typeof x["total"] === "number"
  );
}

/** Garde stricte d'une valeur de retour RenderResult (contrat §3). */
export function validateRenderResult(x: unknown): { ok: true; result: RenderResult } | { ok: false; reason: string } {
  if (!isObject(x)) return { ok: false, reason: "résultat n'est pas un objet" };
  if (!isNonEmptyString(x["jobId"]) || !UUID_RE.test(x["jobId"])) return { ok: false, reason: "jobId manquant ou non-uuid" };
  if (x["status"] !== "done" && x["status"] !== "failed") return { ok: false, reason: "status invalide" };
  if (x["status"] === "done") {
    if (!isNonEmptyString(x["resultPath"])) return { ok: false, reason: "resultPath manquant si done" };
    const rp = x["resultPath"] as string;
    if (rp.includes("/") || rp.includes("\\") || rp === ".." || rp.startsWith(".")) {
      return { ok: false, reason: "resultPath doit être un nom de fichier nu" };
    }
    if (typeof x["outputBytes"] !== "number" || !Number.isInteger(x["outputBytes"]) || (x["outputBytes"] as number) < 0) {
      return { ok: false, reason: "outputBytes invalide" };
    }
  } else {
    if (x["resultPath"] !== null) return { ok: false, reason: "resultPath doit être null si failed" };
    if (!isNonEmptyString(x["error"])) return { ok: false, reason: "error requise si failed" };
    if (!isErrorKind(x["errorKind"])) return { ok: false, reason: "errorKind invalide" };
  }
  if (x["pageCount"] !== undefined && x["pageCount"] !== null && !(isPositiveInt(x["pageCount"]) || x["pageCount"] === 0)) {
    return { ok: false, reason: "pageCount invalide" };
  }
  if (!isTimings(x["timingsMs"])) return { ok: false, reason: "timingsMs invalide" };
  if (x["error"] !== null && x["error"] !== undefined && typeof x["error"] !== "string") return { ok: false, reason: "error invalide" };
  return { ok: true, result: x as unknown as RenderResult };
}