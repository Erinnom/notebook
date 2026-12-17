/**
 * Tests éditeur (jsdom) : synchronisation Y.Text ↔ CodeMirror, décorations de
 * présence distante (étiquettes de pseudo), publication de la présence locale,
 * lecture seule.
 *
 * Le pair distant est simulé comme le fait le provider : encodage de
 * l'awareness d'un second client puis application sur l'awareness de l'éditeur
 * (`encodeAwarenessUpdate`/`applyAwarenessUpdate`, y-protocols).
 */

import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';

import { createCollabDoc } from '../src/collab/ydoc';
import { MarkdownEditor } from '../src/editor/MarkdownEditor';

function setup(readOnly = false) {
  const bundle = createCollabDoc();
  let view: EditorView | null = null;
  const utils = render(
    <MarkdownEditor
      ytext={bundle.ytext}
      awareness={bundle.awareness}
      readOnly={readOnly}
      onReady={(editorView) => {
        view = editorView;
      }}
    />,
  );
  return { ...utils, bundle, getView: (): EditorView => view! };
}

/** Simule la transmission awareness d'un pair (rôle du provider). */
function forwardPeer(bundle: ReturnType<typeof createCollabDoc>, pseudo: string, head: number): void {
  // `Awareness` emprunte son clientID au doc : le pair doit vivre sur son PROPRE
  // Y.Doc, sinon son état fusionne avec l'état local (même clientID, pas de pair).
  const peerDoc = new Y.Doc();
  const peer = new Awareness(peerDoc);
  peer.setLocalStateField('user', {
    pseudo,
    color: '#d64545',
    selection: { anchor: head, head },
    focus: true,
  });
  applyAwarenessUpdate(bundle.awareness, encodeAwarenessUpdate(peer, [peer.clientID]), 'test');
  peer.destroy();
  peerDoc.destroy();
}

describe('MarkdownEditor', () => {
  it('réplique le Y.Text distant dans le document CM', () => {
    const { bundle, container } = setup();
    bundle.ytext.insert(0, '# Bonjour collaboration');
    const content = container.querySelector('.cm-content');
    expect(content?.textContent).toContain('Bonjour collaboration');
  });

  it('pousse les éditions locales dans le Y.Text', () => {
    const { bundle, getView } = setup();
    const view = getView();
    view.dispatch({ changes: { from: 0, insert: 'salut' } });
    expect(bundle.ytext.toString()).toBe('salut');
  });

  it('affiche une étiquette de pseudo pour un pair connecté (charge user du contrat)', async () => {
    const { bundle, container } = setup();
    bundle.ytext.insert(0, 'Hello world');
    forwardPeer(bundle, 'Alice', 5);
    await waitFor(() => {
      const label = container.querySelector('.nb-cursor__label');
      expect(label?.textContent).toBe('Alice');
    });
    // Couleur du pair appliquée via la variable CSS (pas d'injection HTML).
    const cursor = container.querySelector<HTMLElement>('.nb-cursor');
    expect(cursor?.style.getPropertyValue('--nb-cursor-color')).toBe('#d64545');
  });

  it('nettoie un pseudo hostile (pas de HTML, borné à 64)', async () => {
    const { bundle, container } = setup();
    bundle.ytext.insert(0, 'Hello');
    forwardPeer(bundle, '  <b>Alice</b>   au  long  ', 2);
    await waitFor(() => {
      const label = container.querySelector('.nb-cursor__label');
      expect(label?.textContent).toBe('<b>Alice</b> au long');
      expect(label?.querySelector('b')).toBeNull();
    });
  });

  it('publie la présence locale (focus + sélection en offsets Yjs)', async () => {
    const { bundle, getView } = setup();
    bundle.ytext.insert(0, 'abcdef');
    const view = getView();
    view.dispatch({ selection: { anchor: 2, head: 4 } });
    view.focus();
    await waitFor(() => {
      const user = bundle.awareness.getLocalState()?.user as
        | { focus?: boolean; selection?: { anchor: number; head: number } | null }
        | undefined;
      expect(user?.focus).toBe(true);
      expect(user?.selection).toEqual({ anchor: 2, head: 4 });
    });
  });

  it('passe en lecture seule (contenteditable retiré)', () => {
    const { container, getView } = setup(true);
    const content = container.querySelector('.cm-content');
    expect(content?.getAttribute('contenteditable')).not.toBe('true');
    expect(getView().state.readOnly).toBe(true);
  });

  it('applique une coloration syntaxique minimale (titres gras, emphase, code, liens — sans mise en page)', async () => {
    const { bundle, container } = setup();
    bundle.ytext.insert(
      0,
      '# Titre\n\n**gras** *emi* ~~baré~~ `code` [lien](https://x.y)\n\n> cite\n\n- item\n\n```js\nconst a = 1;\n```\n',
    );
    await waitFor(() => {
      // Coloration présente (couleurs/poids du texte uniquement)…
      expect(container.querySelector('.nb-md-heading')).toBeTruthy();
      expect(container.querySelector('.nb-md-strong')).toBeTruthy();
      expect(container.querySelector('.nb-md-emphasis')).toBeTruthy();
      expect(container.querySelector('.nb-md-strikethrough')).toBeTruthy();
      expect(container.querySelector('.nb-md-code')).toBeTruthy();
      expect(container.querySelector('.nb-md-link')).toBeTruthy();
      expect(container.querySelector('.nb-md-quote')).toBeTruthy();
      expect(container.querySelector('.nb-md-list-marker')).toBeTruthy();
      // …et PAS de mise en page : plus de panneau de code pleine largeur,
      // plus de filets citation/hr, plus d'espacements de titres (le
      // ViewPlugin `codeBlockPanel` a été supprimé).
      expect(container.querySelector('.nb-md-fence-line')).toBeNull();
      expect(container.querySelector('.nb-md-quote-line')).toBeNull();
      expect(container.querySelector('.nb-md-hr-line')).toBeNull();
      expect(container.querySelector('.nb-md-hline-1')).toBeNull();
    });
  });

  it('code clôturé : décorations de ligne `nb-md-fenced` (distinct du code inline)', async () => {
    // Le reset « bloc clôturé → mono neutre » passe par la classe de LIGNE
    // (les décorations CM6 s'aplatissent : aucun span wrapper `nb-md-fence`).
    const { bundle, container } = setup();
    bundle.ytext.insert(0, 'texte `inline`\n\n```js\nconst a = 1;\n```\n');
    await waitFor(() => {
      const fencedLines = container.querySelectorAll('.cm-line.nb-md-fenced');
      expect(fencedLines.length).toBeGreaterThanOrEqual(3);
      // Le code inline n'est PAS dans une ligne clôturée.
      const inline = container.querySelector('.nb-md-code');
      expect(inline?.closest('.cm-line')?.classList.contains('nb-md-fenced')).toBe(false);
      // Le corps du bloc clôturé porte bien nb-md-code dans une ligne clôturée.
      expect(fencedLines[1]?.querySelector('.nb-md-code')).toBeTruthy();
    });
  });
});