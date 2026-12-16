/**
 * Configuration lang-markdown + coloration syntaxique « Notion » de l'éditeur.
 *
 * - `markdown({ base: markdownLanguage })` : grammaire GFM (barré, tableaux)
 *   au lieu du CommonMark strict, pour coller aux capacités de Notion.
 * - `notionHighlightStyle` : `HighlightStyle` à classes explicites (`nb-md-*`,
 *   stylées dans `editorTheme` de MarkdownEditor.tsx) — hiérarchie de titres,
 *   gras/italique, liens colorés, code inline teinté, citations atténuées,
 *   marqueurs de listes accentués. Les classes sont sémantiques (pas les noms
 *   auto-générés de `defaultHighlightStyle`) pour être stylables depuis le
 *   thème de l'éditeur.
 * - `styleTags` complémentaires : `FencedCode`/`CodeBlock` →
 *   `special(monospace)` (panneau de code, distinct du code inline
 *   `monospace`) et `ListMark` → `special(list)` (marqueur accentué ; le nœud
 *   liste complet reste neutre pour ne pas teinter tout le texte).
 * - `codeBlockPanel` : CodeMirror colore la syntaxe via des spans INLINE par
 *   ligne — un panneau de code continu (fond pleine largeur) exige donc des
 *   décorations de LIGNE. Ce ViewPlugin décore chaque ligne des blocs clôturés
 *   et des titres (espacement vertical natif sur `.cm-line`).
 */

import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { styleTags, tags } from '@lezer/highlight';
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import { RangeSetBuilder, type Extension } from '@codemirror/state';

/**
 * Coloration Notion-like. L'ORDRE des specs compte : `HighlightStyle.define`
 * émet le CSS dans l'ordre du tableau, donc une spec plus BASSE l'emporte en
 * cas de conflit de propriétés. `nb-md-fence` (spécial) est donc après
 * `nb-md-code` (monospace) pour réinitialiser le style « code inline » à
 * l'intérieur des blocs clôturés.
 */
export const notionHighlightStyle = HighlightStyle.define([
  // Titres : hiérarchie de tailles/poids (tailles dans editorTheme).
  { tag: tags.heading1, class: 'nb-md-h1' },
  { tag: tags.heading2, class: 'nb-md-h2' },
  { tag: tags.heading3, class: 'nb-md-h3' },
  { tag: tags.heading4, class: 'nb-md-h4' },
  { tag: tags.heading5, class: 'nb-md-h5' },
  { tag: tags.heading6, class: 'nb-md-h6' },
  // Emphase.
  { tag: tags.strong, class: 'nb-md-strong' },
  { tag: tags.emphasis, class: 'nb-md-emphasis' },
  { tag: tags.strikethrough, class: 'nb-md-strikethrough' },
  // Liens : texte coloré souligné ; l'URL entre parenthèses reste atténuée.
  { tag: tags.link, class: 'nb-md-link' },
  { tag: tags.url, class: 'nb-md-url' },
  // Code : inline teinté (rouge doux + fond), bloc clôturé réinitialisé.
  { tag: tags.monospace, class: 'nb-md-code' },
  { tag: tags.special(tags.monospace), class: 'nb-md-fence' },
  // Blocs : filet + texte atténué ; listes : marqueurs accentués seulement.
  { tag: tags.quote, class: 'nb-md-quote' },
  { tag: tags.special(tags.list), class: 'nb-md-list-marker' },
  // Ponctuation de markup (#, **, backticks, []()…) : atténuée, comme Notion
  // qui la masque. Séparateur horizontal discret. Métadonnées (langage d'un
  // bloc de code, titres de liens) atténuées italique.
  { tag: tags.processingInstruction, class: 'nb-md-mark' },
  { tag: tags.contentSeparator, class: 'nb-md-hr' },
  { tag: tags.labelName, class: 'nb-md-meta' },
  { tag: tags.string, class: 'nb-md-meta' },
  { tag: tags.escape, class: 'nb-md-mark' },
  { tag: tags.comment, class: 'nb-md-mark' },
]);

/** Tags parser complémentaires (props du nœud, cumulés aux tags lang-markdown). */
const notionStyleTags = styleTags({
  'FencedCode CodeBlock': tags.special(tags.monospace),
  ListMark: tags.special(tags.list),
});

/** Classes de ligne par nœud de titre (espacement vertical au-dessus). */
const headingLineClass: Record<string, string> = {
  ATXHeading1: 'nb-md-hline-1',
  ATXHeading2: 'nb-md-hline-2',
  ATXHeading3: 'nb-md-hline-3',
  ATXHeading4: 'nb-md-hline-4',
  ATXHeading5: 'nb-md-hline-5',
  ATXHeading6: 'nb-md-hline-6',
  SetextHeading1: 'nb-md-hline-1',
  SetextHeading2: 'nb-md-hline-2',
};

const fenceLine = Decoration.line({ class: 'nb-md-fence-line' });
const hrLine = Decoration.line({ class: 'nb-md-hr-line' });
const quoteLine = Decoration.line({ class: 'nb-md-quote-line' });

/**
 * Décorations de ligne : fond pleine largeur pour les blocs de code clôturés
 * (panneau continu — les spans de coloration inline sont par ligne et ne
 * couvrent que la largeur du texte), filet pour les `<hr>`, filet continu
 * pour les citations, espacement vertical au-dessus des titres.
 */
export const codeBlockPanel = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.build(update.view);
      }
    }

    build(view: EditorView): DecorationSet {
      const builder = new RangeSetBuilder<Decoration>();
      // Une décoration de ligne CM6 s'applique via un range de LARGEUR NULLE
      // en début de ligne (cf. `highlightActiveLine` : `lineDeco.range(line.from)`).
      // Un range non nul viderait le texte de la ligne. On collecte donc, par
      // bloc/titre, le début de CHAQUE ligne couverte.
      const marks: Array<{ lineFrom: number; deco: Decoration }> = [];
      const doc = view.state.doc;
      const tree = syntaxTree(view.state);
      const addLines = (from: number, to: number, deco: Decoration): void => {
        const start = doc.lineAt(from);
        const end = doc.lineAt(to);
        for (let n = start.number; n <= end.number; n++) {
          marks.push({ lineFrom: doc.line(n).from, deco });
        }
      };
      tree.iterate({
        enter: (node) => {
          const name = node.name;
          if (name === 'FencedCode' || name === 'CodeBlock') {
            addLines(node.from, node.to, fenceLine);
            return false;
          }
          if (name === 'HorizontalRule') {
            addLines(node.from, node.to, hrLine);
            return false;
          }
          if (name === 'Blockquote' || name === 'BlockQuote') {
            // Filet continu à gauche de TOUTES les lignes de la citation
            // (décoration de ligne ; le span inline ne couvrirait que le
            // texte et se ferait tirer vers le marqueur «>» par la marge).
            addLines(node.from, node.to, quoteLine);
            return false;
          }
          const heading = headingLineClass[name];
          if (heading) {
            // Le titre occupe sa propre ligne : on décore le début de cette
            // ligne pour que la marge supérieure s'y applique.
            const line = doc.lineAt(node.from);
            marks.push({ lineFrom: line.from, deco: Decoration.line({ class: heading }) });
            return false;
          }
        },
      });
      marks.sort((a, b) => a.lineFrom - b.lineFrom);
      for (const mark of marks) builder.add(mark.lineFrom, mark.lineFrom, mark.deco);
      return builder.finish();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Extensions markdown de l'éditeur : grammaire GFM + coloration Notion. */
export function markdownExtensions(): Extension {
  return [
    markdown({
      base: markdownLanguage,
      extensions: { props: [notionStyleTags] },
    }),
    syntaxHighlighting(notionHighlightStyle),
    codeBlockPanel,
  ];
}