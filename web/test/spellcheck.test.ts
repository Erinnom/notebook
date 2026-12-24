/**
 * Tests du mapping orthographe → diagnostics CodeMirror (décision D19).
 * `toDiagnostics` est pur : réponse du proxy server → Diagnostic[] (squiggles,
 * sévérités, actions de remplacement). La dégradation gracieuse
 * (`available: false`) produit zéro diagnostic, sans erreur.
 */

import { describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { forEachDiagnostic } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';

import {
  isBlankedMatch,
  spellcheckLinter,
  stripForSpellcheck,
  strippedRanges,
  toDiagnostics,
} from '../src/editor/spellcheck';
import { markdownExtensions } from '../src/editor/markdown';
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

describe('strippedRanges (régions d’exclusion en coordonnées originales)', () => {
  it('code clôturé + image → deux régions fusionnées, coordonnées exactes', () => {
    // 'Texte.'(0..6) \n\n(6..8) ```js\n(8..14) x\n(14..16) ```(16..19) \n\n(19..21) ![i](i.png)(21..32)
    const doc = 'Texte.\n\n```js\nx\n```\n\n![i](i.png)';
    expect(strippedRanges(mdState(doc))).toEqual([[8, 19], [21, 32]]);
  });

  it('image à lintérieur d’un bloc code → UNE seule région fusionnée', () => {
    const doc = '```js\n![i](i.png)\n```';
    expect(strippedRanges(mdState(doc))).toHaveLength(1);
  });

  it('document sans code ni image → aucune région', () => {
    expect(strippedRanges(mdState('juste du texte.'))).toEqual([]);
  });

  it('code inline → région exacte du backtick', () => {
    const doc = 'texte avec `code` la suite';
    // `code` = 11..17 (backticks compris).
    expect(strippedRanges(mdState(doc))).toEqual([[11, 17]]);
  });
});

describe('isBlankedMatch (bruit LanguageTool sur les régions vidées)', () => {
  // 'prose  '(0..7) \n(7) 12 espaces vidés(8..20) \n(20) 'fin'(21..24)
  const stripped = 'prose  \n            \nfin';
  const ranges: Array<[number, number]> = [[9, 21]];

  it('match entièrement sur du texte vidé → écarté (true)', () => {
    expect(isBlankedMatch(stripped, ranges, 10, 20)).toBe(true);
  });

  it('match de prose pure → conservé (false)', () => {
    expect(isBlankedMatch(stripped, ranges, 0, 5)).toBe(false);
  });

  it('match mêlé (prose + région vidée) → conservé (false)', () => {
    expect(isBlankedMatch(stripped, ranges, 14, 24)).toBe(false);
  });

  it('match sur espaces de prose sans exclusion croisée → conservé', () => {
    // Les espaces « prose  » (5..7) ne croisent aucune région.
    expect(isBlankedMatch(stripped, ranges, 5, 7)).toBe(false);
  });
});

describe('spellcheckLinter : filtre les diagnostics tombant sur du vidé', () => {
  it('ne conserve que les matches de prose (squiggles parasites écartés)', async () => {
    // 'le chat bonjoure'(0..16) \n\n(16..18) bloc clôturé(18..49) \n\n(49..51) 'apres le text.'(51..65)
    const doc = 'le chat bonjoure\n\n```\nCaddy TLS reverse proxy\n```\n\napres le text.';
    const response: SpellcheckResponse = {
      available: true,
      language: 'fr',
      matches: [
        // Prose : conservés.
        { from: 3, to: 7, severity: 'error', message: 'Faute : chat', replacements: [] },
        { from: 8, to: 16, severity: 'error', message: 'Faute : bonjoure', replacements: [] },
        // Région vidée (bloc clôturé 18..49) : écartés — c'est le bruit
        // « espace répétée » de LT sur les lignes vidées en espaces.
        { from: 18, to: 21, severity: 'warning', message: 'Espace répétée', replacements: [] },
        { from: 40, to: 45, severity: 'warning', message: 'Espace répétée', replacements: [] },
      ],
    };
    const fetchSpellcheck = vi.fn(async (_text: string): Promise<SpellcheckResponse> => response);
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [markdownExtensions(), spellcheckLinter(fetchSpellcheck)],
      }),
    });
    // Laisser passer le debounce (750 ms) + la résolution de la promesse.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const messages: string[] = [];
    forEachDiagnostic(view.state, (diagnostic) => messages.push(diagnostic.message));
    view.destroy();
    expect(fetchSpellcheck).toHaveBeenCalledTimes(1);
    expect(messages).toEqual(['Faute : chat', 'Faute : bonjoure']);
  });

  it('document entièrement vidé → aucun appel LT', async () => {
    const doc = '```\nCaddy TLS\n```\n';
    const fetchSpellcheck = vi.fn(async (_text: string): Promise<SpellcheckResponse> => ({
      available: true,
      language: 'fr',
      matches: [],
    }));
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [markdownExtensions(), spellcheckLinter(fetchSpellcheck)],
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    view.destroy();
    expect(fetchSpellcheck).not.toHaveBeenCalled();
  });
});

describe('mathématiques TeX exclues de la vérification (D35)', () => {
  it('vide le display $$…$$ multi-lignes ET l’inline $…$ (exemple utilisateur)', () => {
    const doc =
      'Avant\n\n$$\n\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$ et $E = mc^2$\n\nApres.';
    const out = stripForSpellcheck(mdState(doc));
    expect(out).toHaveLength(doc.length);
    const displayFrom = doc.indexOf('$$');
    const displayTo = doc.indexOf('$$', displayFrom + 2) + 2;
    const inlineFrom = doc.indexOf('$E');
    const inlineTo = doc.indexOf('$', inlineFrom + 2) + 1;
    // Prose préservée autour des math.
    expect(out.slice(0, displayFrom)).toBe('Avant\n\n');
    expect(out.slice(displayTo, inlineFrom)).toBe(' et ');
    expect(out.slice(inlineTo)).toBe('\n\nApres.');
    // Régions math vidées (espaces + sauts de ligne uniquement).
    expect(out.slice(displayFrom, displayTo)).toMatch(/^[ \n]+$/);
    expect(out.slice(inlineFrom, inlineTo)).toMatch(/^[ \n]+$/);
    expect(out).not.toContain('int');
    expect(out).not.toContain('mc');
  });

  it('display en milieu de paragraphe : $$x$$ vidé', () => {
    const out = stripForSpellcheck(mdState('a $$x$$ b'));
    // $$x$$ = 2..7 → 5 espaces vidés ; les 2 espaces de prose (1 et 7)
    // restent → 7 espaces entre « a » et « b ».
    expect(out).toBe('a       b');
  });

  it('devise : « 5 $ et 10 $ », « $50 et $60 », « x$50y$60z » ne sont PAS du math', () => {
    // Règles pandoc tex_math_dollars vérifiées une à une contre pandoc 3.14.
    for (const doc of ['coûte 5 $ et 10 $', 'prix $50 et $60', 'x$50y$60z', 'dollars 100$ et 200$']) {
      expect(stripForSpellcheck(mdState(doc))).toBe(doc);
    }
  });

  it('« \\$ » échappé n’ouvre pas des math', () => {
    expect(stripForSpellcheck(mdState('a \\$b\\$ c'))).toBe('a \\$b\\$ c');
  });

  it('inline sur saut de ligne simple : vidée ; ligne vide : pas du math', () => {
    const docA = 'a $x\nb$c fin';
    const outA = stripForSpellcheck(mdState(docA));
    expect(outA.startsWith('a ')).toBe(true);
    expect(outA.endsWith(' fin')).toBe(true);
    expect(outA.slice(2, 7)).toMatch(/^[ \n]+$/); // $x\nb$c = 2..7

    const docB = 'a $x\n\nb$ fin';
    expect(stripForSpellcheck(mdState(docB))).toBe(docB);
  });

  it('math à l’intérieur d’un bloc code : une seule région fusionnée', () => {
    const doc = 'avant\n\n```\n$x$ et $y$\n```\n\napres';
    expect(strippedRanges(mdState(doc))).toHaveLength(1);
  });

  it('image et math qui se chevauchent : régions fusionnées', () => {
    const doc = 'a $![x](y)$ b';
    expect(strippedRanges(mdState(doc))).toHaveLength(1);
  });

  it('document entièrement mathématique → aucun appel LT', async () => {
    const doc = '$$x^2$$ $y_1$';
    const fetchSpellcheck = vi.fn(async (_text: string): Promise<SpellcheckResponse> => ({
      available: true,
      language: 'fr',
      matches: [],
    }));
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [markdownExtensions(), spellcheckLinter(fetchSpellcheck)],
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    view.destroy();
    expect(fetchSpellcheck).not.toHaveBeenCalled();
  });
});