/**
 * Insertion d'images dans le markdown (barre d'outils « Image »).
 *
 * Deux cibles (voir la décision D15 du contrat render-job §8.1) :
 * - `asset:<id>` — image téléversée (`POST /api/documents/:id/assets`),
 *   résolue par le worker au rendu via le manifeste du job ;
 * - URL `https://…` — résolue par le server à l'enqueue (téléchargement
 *   borné SSRF, puis réécriture du markdown DU JOB en `asset:<id>`).
 */

import type { EditorView } from '@codemirror/view';
import type * as Y from 'yjs';

import { cmPositionToYjsOffset } from '../collab/ydoc';

/**
 * Markdown d'une image : `![alt](cible)`. Les crochets de l'alternative
 * sont échappés (ils casseraient la syntaxe image).
 */
export function imageMarkdown(alt: string, target: string): string {
  const safeAlt = alt.trim().replace(/([\[\]])/g, '\\$1');
  return `![${safeAlt}](${target})`;
}

/** Nom de fichier sans extension (alternative par défaut d'un upload). */
export function imageAltFromFilename(filename: string): string {
  return filename.replace(/\.[A-Za-z0-9]+$/, '');
}

/**
 * Insère `markdown` au curseur courant (offset Yjs dérivé de la position CM,
 * robuste aux edits concurrents — même mécanisme que la présence). Le
 * `yCollab` de l'éditeur répercute l'insertion dans CodeMirror.
 *
 * Retourne `false` si la vue n'est pas disponible (rien à faire).
 */
export function insertMarkdownAtCursor(ytext: Y.Text, view: EditorView | null, markdown: string): boolean {
  if (!view) return false;
  const range = view.state.selection.main;
  const offset = cmPositionToYjsOffset(ytext, ytext.doc, range.head);
  ytext.insert(offset, markdown);
  return true;
}