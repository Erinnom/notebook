/**
 * Configuration lang-markdown (paquet épinglé @codemirror/lang-markdown).
 * Coloration syntaxique Markdown, configuration par défaut sobre : pas de
 * complétion exotique ni de thème imposé (voir MarkdownEditor.tsx).
 */

import { markdown } from '@codemirror/lang-markdown';
import type { Extension } from '@codemirror/state';

export function markdownExtensions(): Extension {
  return markdown();
}