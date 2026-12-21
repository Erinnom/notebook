/**
 * source-map.ts — mapping « élément de l'aperçu → offset source »
 * (double-clic → curseur, décision D20). Les offsets attendus sont calculés
 * à la main : chaque cas verrouille une règle du canon (syntaxe retirée,
 * replis typographiques, désambiguïsation par le bloc, focus = mot cliqué).
 */

import { describe, expect, it } from 'vitest';

import {
  canonizeSource,
  findSourceOffset,
  normalizeRendered,
  resolveTargetOffset,
  targetFromElement,
} from '../src/preview/source-map';

describe('normalizeRendered', () => {
  it('replie la typographie pandoc et collapse les espaces', () => {
    expect(normalizeRendered(' a\u00a0b \u201cc\u201d ')).toBe('a b "c"');
    expect(normalizeRendered('ne\u2013pas\u2026')).toBe('ne-pas...');
    expect(normalizeRendered('l\u2019eau')).toBe("l'eau");
  });
});

describe('canonizeSource', () => {
  it('retire la syntaxe de bloc et de inline en conservant les offsets', () => {
    const { canon, map } = canonizeSource('# Titre\n\n- item un\ntexte `code`.');
    expect(canon).toBe('Titre item un texte code.');
    // « Titre » commence à l'offset 2 (après « # »).
    expect(canon.indexOf('Titre')).toBe(0);
    expect(map[0]).toBe(2);
  });

  it('saute le frontmatter YAML', () => {
    const { canon } = canonizeSource('---\ntitle: X\n---\n\ncorps');
    expect(canon).toBe('corps');
  });
});

describe('resolveTargetOffset — cas de base', () => {
  it('titre : curseur sur le mot cliqué dans le titre', () => {
    // « # Bonjour » : « Bonjour » débute à l'offset 2, « jour » à 5.
    const source = '# Bonjour\n\ntexte.';
    expect(resolveTargetOffset(source, { text: 'Bonjour', focus: 'Bonjour' })).toBe(2);
    expect(resolveTargetOffset(source, { text: 'Bonjour', focus: 'jour' })).toBe(5);
  });

  it('emphase : curseur sur le mot en gras', () => {
    // « Le **noir** chat. » : « noir » à l'offset 5.
    const source = 'Le **noir** chat.';
    expect(resolveTargetOffset(source, { text: 'Le noir chat.', focus: 'noir' })).toBe(5);
  });

  it('typographie pandoc : guillemets courbes comparés aux droits', () => {
    const source = 'il a dit "bonjour"';
    expect(
      resolveTargetOffset(source, { text: 'il a dit \u201cbonjour\u201d', focus: 'bonjour' }),
    ).toBe(10);
  });

  it('liste : curseur sur le texte de l\'élément', () => {
    // « - premier\n- second » : « second » à l'offset 12.
    const source = '- premier\n- second';
    expect(resolveTargetOffset(source, { text: 'second', focus: 'second' })).toBe(12);
  });

  it('lien : le texte du lien est cherchable, focus affiné', () => {
    // « voici [un lien](https://x.fr) ici » : « lien » à l'offset 10.
    const source = 'voici [un lien](https://x.fr) ici';
    expect(resolveTargetOffset(source, { text: 'voici un lien ici', focus: 'lien' })).toBe(10);
  });

  it('code inline et bloc clôturé : contenu cherchable', () => {
    // « voici `npm test` ici » : « npm » à l'offset 7 (5 + espace + backtick).
    expect(resolveTargetOffset('voici `npm test` ici', { text: 'npm test', focus: 'npm' })).toBe(7);
    // Bloc : « intro\n\n```js\nconst x = 1;\n``` » : « x » à l'offset 19.
    expect(
      resolveTargetOffset('intro\n\n```js\nconst x = 1;\n```\n', { text: 'const x = 1;', focus: 'x' }),
    ).toBe(19);
  });

  it('citation : le marqueur est retiré', () => {
    // « > citation ici » : « citation » à l'offset 2.
    expect(resolveTargetOffset('> citation ici', { text: 'citation ici' })).toBe(2);
  });

  it('frontmatter : le corps est mappé, les métadonnées ne le sont pas', () => {
    const source = '---\ntitle: Mon titre\n---\n\ncorps du texte';
    expect(resolveTargetOffset(source, { text: 'corps du texte' })).toBe(26);
    expect(resolveTargetOffset(source, { text: 'Mon titre' })).toBeNull();
  });
});

describe('resolveTargetOffset — désambiguïsation', () => {
  it('le bloc contextuel cible la BONNE occurrence d\'un mot dupliqué', () => {
    // « blanc et noir\n\nchat noir » : le premier « noir » est à 9, le second à 20.
    const source = 'blanc et noir\n\nchat noir';
    expect(resolveTargetOffset(source, { text: 'chat noir', focus: 'noir' })).toBe(20);
    // Sans contexte de bloc, le repli « focus seul » prend la PREMIÈRE occurrence.
    expect(resolveTargetOffset(source, { text: null, focus: 'noir' })).toBe(9);
  });

  it('renvoi de note : le numéro exposant collé est absorbed (chiffres retirés)', () => {
    // « texte[^1] suite » : rendu « texte1 suite », canon « texte suite » ;
    // « suite » à l'offset 10.
    const source = 'texte[^1] suite';
    expect(resolveTargetOffset(source, { text: 'texte1 suite', focus: 'suite' })).toBe(10);
  });

  it('texte décoratif absent de la source : repli par suffixe', () => {
    // « Page 3 - introduction » n'existe pas dans la source ; le suffixe
    // « introduction » (offset 6) donne une position utile.
    const source = 'voici introduction ici';
    expect(resolveTargetOffset(source, { text: 'Page 3 - introduction' })).toBe(6);
  });

  it('aucun match : null (le double-clic ne fait rien)', () => {
    expect(resolveTargetOffset('bonjour', { text: 'zzz' })).toBeNull();
    expect(resolveTargetOffset('bonjour', { text: null })).toBeNull();
  });
});

describe('resolveTargetOffset — images et HR', () => {
  it('image : alt cherchable, jeton en repli littéral', () => {
    // « ![photo](asset:123) » : alt à 2, jeton à 9.
    const source = '![photo](asset:123)';
    expect(resolveTargetOffset(source, { text: 'photo', src: 'asset:123' })).toBe(2);
    expect(resolveTargetOffset(source, { text: null, src: 'asset:123' })).toBe(9);
    // URI data: inlinée par le worker : jamais cherchable, sans texte → null.
    expect(resolveTargetOffset(source, { text: null, src: 'data:image/png;base64,xxx' })).toBeNull();
  });

  it('hr : première ligne du séparateur', () => {
    // « avant\n\n---\napres » : la HR « --- » débute à l'offset 7.
    expect(resolveTargetOffset('avant\n\n---\napres', { text: null, hr: true })).toBe(7);
  });
});

describe('findSourceOffset (enveloppe)', () => {
  it('délégue à resolveTargetOffset', () => {
    expect(findSourceOffset('# Titre\n\ntexte.', 'Titre')).toBe(2);
  });
});

describe('targetFromElement (DOM rendu)', () => {
  it('élément inline cliqué : bloc = contexte, inline = focus', () => {
    document.body.innerHTML = '<p>Le <strong>noir</strong> chat.</p>';
    const strong = document.querySelector('strong') as Element;
    // Sélection navigateur (mot du double-clic) prioritaire.
    expect(targetFromElement(strong, 'noir')).toEqual({ text: 'Le noir chat.', focus: 'noir' });
    // Sans sélection : l'élément inline cliqué sert de focus.
    expect(targetFromElement(strong)).toEqual({ text: 'Le noir chat.', focus: 'noir' });
    // Paragraphle nu : texte seul, pas de focus.
    const p = document.querySelector('p') as Element;
    expect(targetFromElement(p)).toEqual({ text: 'Le noir chat.', focus: null });
    document.body.innerHTML = '';
  });

  it('image : alt + source ; hr : cible spéciale', () => {
    document.body.innerHTML = '<img src="asset:9" alt="ma photo"><hr>';
    const img = document.querySelector('img') as Element;
    expect(targetFromElement(img)).toEqual({ text: 'ma photo', src: 'asset:9', focus: null });
    const hr = document.querySelector('hr') as Element;
    expect(targetFromElement(hr)).toEqual({ text: null, hr: true });
    document.body.innerHTML = '';
  });

  it('bloc vide sans sélection : null', () => {
    document.body.innerHTML = '<p></p>';
    expect(targetFromElement(document.querySelector('p') as Element)).toBeNull();
    document.body.innerHTML = '';
  });
});