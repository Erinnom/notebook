/**
 * Éditeur Markdown collaboratif : CodeMirror 6 + Yjs.
 *
 * Composition (voir REPORT-phase2.md pour la motivation) :
 * - `yCollab(ytext, awareness, { undoManager })` (y-codemirror.next 0.3.6) :
 *   synchronisation Y.Text ↔ document CM, carets distants via positions
 *   relatives (plugin intégré), undo/redo collaboratif (UndoManager sur ytext).
 * - `remoteCursorLabels` (src/editor/cursors.ts) : étiquettes de pseudo
 *   persistantes par-dessus les carets intégrés (charge `user` du contrat).
 * - Présence locale : sélection/focus publiés dans l'awareness (throttle
 *   100 ms), offsets convertis en offsets Yjs (contrat §2).
 * - Lecture seule : `EditorState.readOnly` + `EditorView.editable` (le server
 *   impose le vrai readOnly côté connexion — ici c'est cosmétique + cohérent).
 */

import { basicSetup } from 'codemirror';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';

import { cmPositionToYjsOffset, setLocalPresence } from '../collab/ydoc';
import { markdownExtensions } from './markdown';
import { remoteCursorLabels } from './cursors';

/** Throttle de la publication de présence (pas de spam à chaque frappe). */
const PRESENCE_THROTTLE_MS = 100;

export interface MarkdownEditorProps {
  ytext: Y.Text;
  awareness: Awareness;
  /** Lecture seule (invité role=read, ou document non propriétaire). */
  readOnly?: boolean;
  /** Callback après création de la vue (tests, focus programmatique). */
  onReady?: (view: EditorView) => void;
  /** Callback sur chaque changement de contenu (aperçus). */
  onContentChange?: (markdown: string) => void;
}

/**
 * Thème « Notion » : page blanche aérée, texte sans-serif, line-height
 * confortable. Les classes `nb-md-*` portent la coloration syntaxique
 * (voir editor/markdown.ts — `notionHighlightStyle` émet ces classes).
 * L'ordre des specs suit celui du HighlightStyle : en cas de conflit, la
 * spec la plus BASSE l'emporte (`nb-md-fence` réinitialise le style de code
 * inline à l'intérieur des panneaux de code).
 */
const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--nb-surface)',
    color: 'var(--nb-text)',
    fontSize: '1rem',
  },
  '.cm-content': {
    fontFamily: 'var(--nb-font)',
    padding: '1.25rem 2rem',
    lineHeight: '1.7',
    caretColor: 'var(--nb-accent)',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--nb-accent) 16%, transparent)',
  },
  '& ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--nb-accent) 16%, transparent)',
  },
  // Ligne active : pas de surlignage (Notion n'en a pas).
  '.cm-activeLine': {
    backgroundColor: 'transparent',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--nb-surface)',
    borderRight: 'none',
    color: 'var(--nb-text-muted)',
    fontSize: '0.72rem',
  },
  '&.cm-focused': {
    outline: 'none',
  },

  /* Titres : hiérarchie Notion — H1 bien plus grand, gras, espacé. */
  '.nb-md-h1': {
    fontSize: '1.6em',
    fontWeight: '700',
    letterSpacing: '-0.01em',
  },
  '.nb-md-h2': {
    fontSize: '1.32em',
    fontWeight: '700',
    letterSpacing: '-0.01em',
  },
  '.nb-md-h3': {
    fontSize: '1.14em',
    fontWeight: '700',
  },
  '.nb-md-h4': {
    fontSize: '1.05em',
    fontWeight: '700',
  },
  '.nb-md-h5': {
    fontSize: '1em',
    fontWeight: '700',
  },
  '.nb-md-h6': {
    fontSize: '0.92em',
    fontWeight: '700',
    color: 'var(--nb-text-muted)',
  },
  /* Espacement vertical au-dessus des titres (décorations de ligne). */
  '.nb-md-hline-1': { marginTop: '1.1em' },
  '.nb-md-hline-2': { marginTop: '0.9em' },
  '.nb-md-hline-3': { marginTop: '0.75em' },
  '.nb-md-hline-4': { marginTop: '0.6em' },
  '.nb-md-hline-5': { marginTop: '0.5em' },
  '.nb-md-hline-6': { marginTop: '0.5em' },

  /* Emphase. */
  '.nb-md-strong': {
    fontWeight: '700',
    color: 'var(--nb-text)',
  },
  '.nb-md-emphasis': {
    fontStyle: 'italic',
  },
  '.nb-md-strikethrough': {
    textDecoration: 'line-through',
    color: 'var(--nb-text-muted)',
  },

  /* Liens : accent souligné discret ; URL entre parenthèses atténuée. */
  '.nb-md-link': {
    color: 'var(--nb-accent)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    textDecorationThickness: '1px',
  },
  '.nb-md-url': {
    color: 'var(--nb-text-muted)',
  },

  /* Code : inline teinté (fond doux, texte rouge sombre, mono). */
  '.nb-md-code': {
    fontFamily: 'var(--nb-font-mono)',
    fontSize: '0.88em',
    color: 'var(--nb-danger)',
    backgroundColor: 'color-mix(in srgb, var(--nb-text) 7%, transparent)',
    borderRadius: '4px',
    padding: '0.1em 0.3em',
  },
  /* Bloc clôturé : le style inline est réinitialisé ; le panneau (fond
     pleine largeur) vient de .nb-md-fence-line (décoration de ligne).
     Le corps d'un bloc clôturé est un nœud CodeText (enfant de FencedCode)
     tagué `monospace` : il hérite de .nb-md-code même si le parent porte
     special(monospace) — les tags ne s'héritent pas aux enfants. La
     réinitialisation se fait donc par descendance (spécificité 0-2-0,
     gagnante sur .nb-md-code quel que soit l'ordre du CSS). */
  '.nb-md-fence': {
    backgroundColor: 'transparent',
    color: 'var(--nb-text)',
    borderRadius: '0',
    padding: '0',
    fontSize: '0.9em',
  },
  '.nb-md-fence-line': {
    backgroundColor: 'var(--nb-bg)',
  },
  '.nb-md-fence-line .nb-md-code': {
    backgroundColor: 'transparent',
    color: 'var(--nb-text)',
    borderRadius: '0',
    padding: '0',
    fontSize: '0.9em',
  },

  /* Citations : filet continu à gauche des lignes (décoration de ligne,
     voir codeBlockPanel) + texte atténué. */
  '.nb-md-quote': {
    color: 'var(--nb-text-muted)',
  },
  '.nb-md-quote-line': {
    borderLeft: '3px solid var(--nb-border-strong)',
  },

  /* Listes : seuls les marqueurs (- , 1.) sont accentués, pas le texte. */
  '.nb-md-list-marker': {
    color: 'var(--nb-accent)',
    fontWeight: '600',
  },

  /* Ponctuation de markup et métadonnées : atténuées (Notion les masque). */
  '.nb-md-mark': {
    color: 'var(--nb-text-muted)',
  },
  '.nb-md-meta': {
    color: 'var(--nb-text-muted)',
    fontStyle: 'italic',
  },
  '.nb-md-hr': {
    color: 'transparent',
    borderBottom: '1px solid var(--nb-border)',
  },
  '.nb-md-hr-line': {
    borderBottom: '1px solid var(--nb-border)',
  },
});

export function MarkdownEditor({
  ytext,
  awareness,
  readOnly = false,
  onReady,
  onContentChange,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    let view: EditorView | null = null;
    let lastPresence = 0;
    let pendingPresence: ReturnType<typeof setTimeout> | null = null;

    const publishPresence = (): void => {
      if (!view) return;
      const now = Date.now();
      const apply = (): void => {
        if (!view) return;
        lastPresence = Date.now();
        pendingPresence = null;
        const range = view.state.selection.main;
        if (!range) {
          setLocalPresence(awareness, null, view.hasFocus);
          return;
        }
        const anchor = cmPositionToYjsOffset(ytext, ytext.doc, range.anchor);
        const head = cmPositionToYjsOffset(ytext, ytext.doc, range.head);
        setLocalPresence(awareness, { anchor, head }, view.hasFocus);
      };
      if (now - lastPresence >= PRESENCE_THROTTLE_MS) {
        apply();
      } else if (!pendingPresence) {
        pendingPresence = setTimeout(apply, PRESENCE_THROTTLE_MS - (now - lastPresence));
      }
    };

    // UndoManager explicite (undo collaboratif : les edits locaux sont
    // undo-able, les edits distants ne polluent pas la pile) — détruit au
    // démontage.
    const undoManager = new Y.UndoManager(ytext);

    const extensions: Extension[] = [
      basicSetup,
      markdownExtensions(),
      EditorView.lineWrapping,
      yCollab(ytext, awareness, { undoManager }),
      remoteCursorLabels(ytext, awareness),
      editorTheme,
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.focusChanged || update.docChanged) {
          publishPresence();
        }
        if (update.docChanged && onContentChange) {
          onContentChange(update.state.doc.toString());
        }
      }),
      EditorView.domEventHandlers({
        focus: () => false,
        blur: () => {
          publishPresence();
          return false;
        },
      }),
    ];

    view = new EditorView({
      state: EditorState.create({ extensions }),
      parent: host,
    });
    // Présence initiale : focus faux tant que l'utilisateur n'a pas interagi.
    setLocalPresence(awareness, null, false);
    view.dom.addEventListener('focusin', publishPresence);
    onReady?.(view);

    return () => {
      view?.dom.removeEventListener('focusin', publishPresence);
      if (pendingPresence) clearTimeout(pendingPresence);
      undoManager.destroy();
      view?.destroy();
      view = null;
    };
    // La vue est recréée si readOnly change (EditorState.readOnly figé à la
    // création). ytext/awareness sont stables par document (gérés par
    // l'appelant) ; onReady/onContentChange doivent être stables (useCallback).
  }, [readOnly, ytext, awareness, onReady, onContentChange]);

  return <div ref={hostRef} className="nb-editor-host" data-readonly={readOnly ? 'true' : 'false'} />;
}