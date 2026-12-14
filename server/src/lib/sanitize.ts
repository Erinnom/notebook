/**
 * sanitize.ts — nettoyage des entrées utilisateur (noms de fichiers, pseudos).
 *
 * Aucun chemin absolu dérivé du nom d'origine : `storage_path` est déterministe
 * (`uploads/<document_id>/<asset_id>.<ext>`), le nom d'origine n'est que
 * affichage (borné 200, sans séparateurs ni caractères de contrôle).
 */

/** Nom de fichier d'origine : basename, sans contrôle, borné 200. */
export function sanitizeFilename(name: string): string {
  let base = name.replaceAll("\\", "/").split("/").pop() ?? name;
  // eslint-disable-next-line no-control-regex
  base = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  // Pas de traversée de répertoire même en affichage.
  while (base.startsWith(".")) base = base.slice(1);
  base = base.replace(/\s+/g, " ").slice(0, 200).trim();
  return base.length > 0 ? base : "image";
}

/** Pseudo affiché (1..64) : sans balises HTML ni contrôle, borné 64. */
export function sanitizePseudo(raw: string): string {
  // eslint-disable-next-line no-control-regex
  let s = raw.replace(/<[^>]*>/g, "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  s = s.replace(/\s+/g, " ").slice(0, 64).trim();
  return s;
}

/** Courte écharpe de texte pour messages d'erreur stockés (≤ 500 octets). */
export function truncateError(message: string, maxBytes = 500): string {
  let out = message.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, maxBytes);
  while (Buffer.byteLength(out, "utf8") > maxBytes) out = out.slice(0, -1);
  return out;
}