/**
 * Configuration lang-markdown + coloration syntaxique MINIMALE de l'éditeur
 * (brief utilisateur 2026-12-16 : « éditeur simple sans mise en page »).
 *
 * - `markdown({ base: markdownLanguage })` : grammaire GFM (barré, tableaux)
 *   au lieu du CommonMark strict.
 * - `simpleHighlightStyle` : `HighlightStyle` à classes explicites (`nb-md-*`,
 *   stylées dans `editorTheme` de MarkdownEditor.tsx) — coloration UNIQUEMENT
 *   (couleurs/poids du texte) : gras/italique/barré, code inline teinté,
 *   liens colorés, marqueurs de listes accentués, titres en GRAS SIMPLE (un
 *   seul gabarit — pas de tailles graduées H1→H6 : la mise en page vrai du
 *   document se voit dans l'aperçu, pas dans l'éditeur).
 * - AUCUNE décorations de mise en page : plus de panneau de code pleine
 *   largeur (ViewPlugin `codeBlockPanel` supprimé), plus de filets citation/hr,
 *   plus d'espacements verticaux au-dessus des titres.
 * - `styleTags` complémentaires : `FencedCode`/`CodeBlock` →
 *   `special(monospace)` (code en mono neutre, distinct du code inline
 *   teinté — les tags ne s'héritent pas aux enfants, le reset se fait par
 *   descendance dans le thème) et `ListMark` → `special(list)` (marqueur
 *   accentué ; le nœud liste complet reste neutre).
 */

import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { styleTags, tags } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';

/**
 * Coloration minimale. L'ORDRE des specs compte : `HighlightStyle.define`
 * émet le CSS dans l'ordre du tableau, donc une spec plus BASSE l'emporte en
 * cas de conflit de propriétés. `nb-md-fence` (mono neutre) est donc après
 * `nb-md-code` (inline teinté) pour réinitialiser le style « code inline » à
 * l'intérieur des blocs clôturés.
 */
export const simpleHighlightStyle = HighlightStyle.define([
  // Titres : UN SEUL gabarit — gras, même taille que le texte (pas de
  // hiérarchie de tailles : c'est de la coloration, pas de la mise en page).
  { tag: tags.heading1, class: 'nb-md-heading' },
  { tag: tags.heading2, class: 'nb-md-heading' },
  { tag: tags.heading3, class: 'nb-md-heading' },
  { tag: tags.heading4, class: 'nb-md-heading' },
  { tag: tags.heading5, class: 'nb-md-heading' },
  { tag: tags.heading6, class: 'nb-md-heading' },
  // Emphase.
  { tag: tags.strong, class: 'nb-md-strong' },
  { tag: tags.emphasis, class: 'nb-md-emphasis' },
  { tag: tags.strikethrough, class: 'nb-md-strikethrough' },
  // Liens : texte coloré souligné ; l'URL entre parenthèses reste atténuée.
  { tag: tags.link, class: 'nb-md-link' },
  { tag: tags.url, class: 'nb-md-url' },
  // Code : inline teinté (fond doux), bloc clôturé en mono neutre.
  { tag: tags.monospace, class: 'nb-md-code' },
  { tag: tags.special(tags.monospace), class: 'nb-md-fence' },
  // Citations : texte atténué (PAS de filet). Marqueurs de listes accentués.
  { tag: tags.quote, class: 'nb-md-quote' },
  { tag: tags.special(tags.list), class: 'nb-md-list-marker' },
  // Ponctuation de markup (#, **, backticks, []()…) : atténuée pour garder
  // le texte lisible. Séparateur horizontal discret. Métadonnées atténuées.
  { tag: tags.processingInstruction, class: 'nb-md-mark' },
  { tag: tags.contentSeparator, class: 'nb-md-hr' },
  { tag: tags.labelName, class: 'nb-md-meta' },
  { tag: tags.string, class: 'nb-md-meta' },
  { tag: tags.escape, class: 'nb-md-mark' },
  { tag: tags.comment, class: 'nb-md-mark' },
]);

/** Tags parser complémentaires (props du nœud, cumulés aux tags lang-markdown). */
const simpleStyleTags = styleTags({
  'FencedCode CodeBlock': tags.special(tags.monospace),
  ListMark: tags.special(tags.list),
});

/** Extensions markdown de l'éditeur : grammaire GFM + coloration minimale. */
export function markdownExtensions(): Extension {
  return [
    markdown({
      base: markdownLanguage,
      extensions: { props: [simpleStyleTags] },
    }),
    syntaxHighlighting(simpleHighlightStyle),
  ];
}