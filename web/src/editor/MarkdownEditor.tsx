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

/** Thème sobre : pas de couleur imposée, focus discret. */
const editorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--nb-surface)',
    fontSize: '0.92rem',
  },
  '.cm-content': {
    fontFamily: 'var(--nb-font-mono)',
    padding: '0.75rem 0',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--nb-bg)',
    borderRight: '1px solid var(--nb-border)',
    color: 'var(--nb-text-muted)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
  },
  '&.cm-focused': {
    outline: 'none',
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