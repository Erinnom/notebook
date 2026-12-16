/**
 * Tests des helpers d'insertion d'images (barre d'outils « Image ») :
 * construction du markdown (`![alt](asset:<id>)` / `![alt](<url>)`) et
 * insertion au curseur via la chaîne Yjs (éditeur CodeMirror réel, jsdom).
 */

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';

import { createCollabDoc } from '../src/collab/ydoc';
import { MarkdownEditor } from '../src/editor/MarkdownEditor';
import { imageAltFromFilename, imageMarkdown, insertMarkdownAtCursor } from '../src/editor/images';

describe('imageMarkdown', () => {
  it('construit ![alt](asset:<id>)', () => {
    expect(imageMarkdown('photo', 'asset:c3d4e5f6')).toBe('![photo](asset:c3d4e5f6)');
  });

  it('construit ![alt](<url>) pour une URL distante (D15)', () => {
    expect(imageMarkdown('schema', 'https://example.org/x.png')).toBe('![schema](https://example.org/x.png)');
  });

  it('alternative vide et crochets échappés', () => {
    expect(imageMarkdown('', 'asset:abc')).toBe('![](asset:abc)');
    expect(imageMarkdown('a]b[c', 'asset:abc')).toBe('![a\\]b\\[c](asset:abc)');
  });

  it('nom de fichier → alternative sans extension', () => {
    expect(imageAltFromFilename('photo.png')).toBe('photo');
    expect(imageAltFromFilename('rapport.final.jpeg')).toBe('rapport.final');
  });
});

describe('insertMarkdownAtCursor', () => {
  function setup() {
    const bundle = createCollabDoc();
    let view: EditorView | null = null;
    render(
      <MarkdownEditor
        ytext={bundle.ytext}
        awareness={bundle.awareness}
        onReady={(editorView) => {
          view = editorView;
        }}
      />,
    );
    return { bundle, getView: (): EditorView => view! };
  }

  it('insère au curseur (début) dans le Y.Text', () => {
    const { bundle, getView } = setup();
    bundle.ytext.insert(0, '# Doc');
    expect(insertMarkdownAtCursor(bundle.ytext, getView(), '![x](asset:1)')).toBe(true);
    expect(bundle.ytext.toString()).toBe('![x](asset:1)# Doc');
  });

  it('insère à la position du curseur déplacé', () => {
    const { bundle, getView } = setup();
    bundle.ytext.insert(0, '# Doc');
    const view = getView();
    view.dispatch({ selection: { anchor: 5 } });
    insertMarkdownAtCursor(bundle.ytext, view, '\n![x](asset:1)');
    expect(bundle.ytext.toString()).toBe('# Doc\n![x](asset:1)');
  });

  it("retourne false sans vue (rien n'est inséré)", () => {
    const bundle = createCollabDoc();
    expect(insertMarkdownAtCursor(bundle.ytext, null, '![x](asset:1)')).toBe(false);
    expect(bundle.ytext.toString()).toBe('');
  });
});