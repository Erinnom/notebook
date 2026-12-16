/**
 * env.ts — lecture de la configuration worker (contrat render-job.md §9).
 *
 * Ce sont des variables de CONFIG, pas des secrets : aucun DATABASE_URL,
 * aucun cookie applicatif. Toutes les valeurs ont des défauts utilisables
 * en dev local (sous worker/.tmp/) ; en production (conteneur), tout est
 * fourni par l'environnement (montages /workspace, /uploads, /results, /style).
 *
 * REDIS_URL est lu mais non utilisé en Phase 1 (la file arrive en Phase 2).
 */

import { fileURLToPath } from "node:url";
import path from "node:path";

export interface WorkerEnv {
  /** Racine des assets (montage lecture seule en production). */
  uploadsDir: string;
  /** Racine des rendus écrits (montage unique en écriture). */
  resultsDir: string;
  /** Répertoires par tâche (tmpfs en production). */
  tmpDir: string;
  /** Registre de thèmes PDF `themes/<slug>/` (template.latex +
    *  template-style.sty + filters/*.lua), preview.css (HTML). */
  styleDir: string;
  /** Filtres Lua (par défaut : <dossierDuPaquet>/filters). */
  filtersDir: string;
  /** Fichier texmf.cnf embarqué du worker (openin_any/openout_any). */
  texmfCnf: string;
  /** Binaire pandoc (PATH par défaut). */
  pandocBin: string;
  /** Stratégie LaTeX : "auto" (binaire si présent, sinon podman), "binary", "podman". */
  latexEngine: "auto" | "binary" | "podman";
  /** Image podman fournie du TeX Live (stratégie podman). */
  podmanImage: string;
  /** Binaire podman. */
  podmanBin: string;
  /** Volume podman persistant pour le cache fontconfig (stratégie podman).
   *  Sans lui, chaque conteneur reconstruit le cache police (~3,6 s par
   *  première passe xelatex ; cf. REPORT-phase1.md). */
  fontconfigVolume: string;
  /** Slots BullMQ (Phase 2). */
  workerConcurrency: number;
  nodeEnv: string;
  /** Lu pour Phase 2, non utilisé en Phase 1. */
  redisUrl: string | null;
}

/** Racine du paquet worker (…/worker), quelque soit le cwd. */
export const workerRoot: string = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function envStr(name: string, fallback: string): string {
  const v = process.env[name];
  return v !== undefined && v.length > 0 ? v : fallback;
}

function envInt(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v.length === 0) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Charge la configuration. `overrides` permet aux tests/CLI de cibler un
 * répertoire de travail dédié sans toucher à l'environnement.
 */
export function loadEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  const devTmp = path.join(workerRoot, ".tmp");
  const env: WorkerEnv = {
    uploadsDir: envStr("UPLOADS_DIR", path.join(devTmp, "uploads")),
    resultsDir: envStr("RESULTS_DIR", path.join(devTmp, "results")),
    tmpDir: envStr("TMP_DIR", path.join(devTmp, "jobs")),
    styleDir: envStr("STYLE_DIR", path.join(workerRoot, "style")),
    filtersDir: envStr("FILTERS_DIR", path.join(workerRoot, "filters")),
    texmfCnf: envStr("TEXMF_WORKER_CNF", path.join(workerRoot, "texmf", "texmf.cnf")),
    pandocBin: envStr("PANDOC_BIN", "pandoc"),
    latexEngine: (envStr("LATEX_ENGINE", "auto") as WorkerEnv["latexEngine"]),
    podmanImage: envStr("PODMAN_IMAGE", "docker.io/texlive/texlive:latest"),
    podmanBin: envStr("PODMAN_BIN", "podman"),
    fontconfigVolume: envStr("NOTEBOOK_FONTCONFIG_VOLUME", "notebook-tex-fontconfig"),
    workerConcurrency: envInt("WORKER_CONCURRENCY", 2),
    nodeEnv: envStr("NODE_ENV", "development"),
    redisUrl: process.env["REDIS_URL"] && process.env["REDIS_URL"].length > 0 ? process.env["REDIS_URL"] : null,
  };
  return { ...env, ...overrides };
}