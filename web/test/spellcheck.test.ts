/**
 * Tests du mapping orthographe → diagnostics CodeMirror (décision D19).
 * `toDiagnostics` est pur : réponse du proxy server → Diagnostic[] (squiggles,
 * sévérités, actions de remplacement). La dégradation gracieuse
 * (`available: false`) produit zéro diagnostic, sans erreur.
 */

import { describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { EditorView } from '@codemirror/view';

import { stripForSpellcheck, toDiagnostics } from '../src/editor/spellcheck';
import type { SpellcheckResponse } from '../src/api/types';

const viewStub = () => ({ dispatch: vi.fn() }) as unknown as EditorView & {
  dispatch: ReturnType<typeof vi.fn>;
};

/** État CM avec le parseur markdown de l'éditeur (même grammaire GFM). */
const mdState = (doc: string) =>
  EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });

describe('toDiagnostics (orthographe LanguageTool)', () => {
  it('available false → aucun diagnostic (dégradation gracieuse)', () => {
    const response: SpellcheckResponse = { available: false, language: 'fr', matches: [] };
    expect(toDiagnostics(response)).toEqual([]);
  });

  it('mappe offsets, sévérités et source ; actions = suggestions', () => {
    const response: SpellcheckResponse = {
      available: true,
      language: 'fr',
      matches: [
        {
          from: 3,
          to: 11,
          severity: 'error',
          message: "Faute d'orthographe",
          replacements: ['bonjour', 'bonjours'],
        },
        {
          from: 20,
          to: 22,
          severity: 'warning',
          message: 'Accord sujet-verbe',
          replacements: [],
        },
      ],
    };
    const diagnostics = toDiagnostics(response);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatchObject({
      from: 3,
      to: 11,
      severity: 'error',
      source: 'LanguageTool',
    });
    expect(diagnostics[0]!.actions).toHaveLength(2);
    expect(diagnostics[0]!.actions![0]!.name).toBe('bonjour');
    // Sévérité warning conservée, sans actions (pas de suggestion).
    expect(diagnostics[1]!.severity).toBe('warning');
    expect(diagnostics[1]!.actions).toEqual([]);
  });

  it("l'action de remplacement dispatche la correction aux positions courantes", () => {
    const view = viewStub();
    const response: SpellcheckResponse = {
      available: true,
      language: 'fr',
      matches: [
        { from: 3, to: 11, severity: 'error', message: 'x', replacements: ['bonjour'] },
      ],
    };
    const [diagnostic] = toDiagnostics(response);
    // CM6 passe les positions COURANTES (le doc peut avoir bougé) :
    // apply(view, from, to) — ici 7→14 après une insertion antérieure.
    diagnostic!.actions![0]!.apply(view, 7, 15);
    expect(view.dispatch).toHaveBeenCalledWith({
      changes: { from: 7, to: 15, insert: 'bonjour' },
    });
  });
});

describe('stripForSpellcheck (code et images non fournis à LT — D22)', () => {
  it('vide un bloc de code clôturé, prose et offsets inchangés', () => {
    const doc = 'Texte avant.\n\n```js\nconst x = 1;\n```\n\nTexte apres.';
    const out = stripForSpellcheck(mdState(doc));
    expect(out).toHaveLength(doc.length);
    expect(out.slice(0, 12)).toBe('Texte avant.');
    expect(out.slice(38)).toBe('Texte apres.');
    // Région code (14..36) : espaces et sauts de ligne uniquement.
    expect(out.slice(14, 36)).toMatch(/^[ \n]+$/);
  });

  it('préserve les sauts de ligne dans la région vidée', () => {
    const doc = 'Avant.\n\n```\na\nb\nc\n```\n\nApres.';
    const out = stripForSpellcheck(mdState(doc));
    // FencedCode = 8..21 (ouverture à la clôture comprise).
    const region = out.slice(8, 21);
    expect(region).toMatch(/^[ \n]+$/);
    expect(region).toContain('\n');
    expect(out.slice(23)).toBe('Apres.');
  });

  it('vide un bloc de code INDENTÉ (4 espaces, après ligne vide)', () => {
    const doc = 'Texte.\n\n    code indente ici\n    sur deux lignes\n\nApres.';
    const out = stripForSpellcheck(mdState(doc));
    expect(out).toHaveLength(doc.length);
    expect(out.slice(0, 6)).toBe('Texte.');
    expect(out.slice(50)).toBe('Apres.');
    // CodeBlock = 8..48.
    expect(out.slice(8, 48)).toMatch(/^[ \n]+$/);
  });

  it('vide le code inline sans toucher à la prose adjacente', () => {
    const doc = 'texte avec `code inline` et la suite';
    const out = stripForSpellcheck(mdState(doc));
    // `code inline` = 13 espaces ; les espaces de prose (avant/après)
    // sont conservés → 15 espaces entre « avec » et « et ».
    expect(out).toMatch(/avec {15}et la suite$/);
    expect(out).toHaveLength(doc.length);
  });

  it('vide une image inline, une image en référence et un <img> HTML', () => {
    const doc = 'voici ![alt](image.png) puis ![ref][r] et <img src="x.png">fin';
    const out = stripForSpellcheck(mdState(doc));
    expect(out).toHaveLength(doc.length);
    expect(out.startsWith('voici ')).toBe(true);
    expect(out).toMatch(/puis {11}et {18}fin$/);
    expect(out).not.toContain('image.png');
    expect(out).not.toContain('<img');
  });

  it('document entièrement composé de code → chaîne vide (pas d’appel LT)', () => {
    const doc = '```py\ndef f():\n    return 1\n```\n';
    const out = stripForSpellcheck(mdState(doc));
    expect(out.trim()).toBe('');
  });

  it('document vide → chaîne vide', () => {
    expect(stripForSpellcheck(mdState(''))).toBe('');
  });

  it('liste et citation ne sont PAS vidées (pas du code)', () => {
    const doc = 'Texte\n\n- element de liste\n- autre\n\n> citation\n\nFin.';
    expect(stripForSpellcheck(mdState(doc))).toBe(doc);
  });

  it('longueur préservée malgré des emojis (paires surrogates) dans le code', () => {
    const doc = 'avant\n\n```sh\necho 🎉\n```\n\napres';
    const out = stripForSpellcheck(mdState(doc));
    expect(out).toHaveLength(doc.length);
    expect(out.startsWith('avant')).toBe(true);
    expect(out.endsWith('apres')).toBe(true);
  });

  it('image à l’intérieur d’un bloc code : chevauchement fusionné', () => {
    const doc = 'avant\n\n```\n![x](y.png)\n```\n\napres';
    const out = stripForSpellcheck(mdState(doc));
    expect(out).toHaveLength(doc.length);
    expect(out.startsWith('avant')).toBe(true);
    expect(out.endsWith('apres')).toBe(true);
  });
});