/**
 * render/results.ts — lecture sécurisée de RESULTS_DIR.
 *
 * `result_path` est un NOM NU produit par le worker ("<jobId>.pdf|.html") ;
 * on rejoint RESULTS_DIR nous-mêmes (render-job.md §3 : jamais de chemin
 * absolu fourni par le worker). Garde-fou : pas de séparateur, pas de `..`,
 * pas d'octet nul — sinon 404 plutôt que fuite de structure.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";

export interface ResultFile {
  body: Buffer;
  contentType: string;
}

/** Nom nu valide : pas de `/` `\`, pas `.`, pas `..`, pas caché, pas de nul. */
export function isBareFileName(name: string): boolean {
  if (name.length === 0 || name.length > 255) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return false;
  if (name === "." || name === "..") return false;
  if (name.startsWith(".")) return false;
  return true;
}

export function contentTypeForResult(name: string): string {
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".html")) return "text/html; charset=utf-8";
  return "application/octet-stream";
}

/** Lit RESULTS_DIR/<bareName> ; null si absent ou nom suspect. */
export async function readResultFile(resultsDir: string, bareName: string | null): Promise<ResultFile | null> {
  if (!bareName || !isBareFileName(bareName)) return null;
  const full = path.join(resultsDir, bareName);
  try {
    const info = await stat(full);
    if (!info.isFile()) return null;
    const body = await readFile(full);
    return { body, contentType: contentTypeForResult(bareName) };
  } catch {
    return null;
  }
}