/**
 * Tests du frontmatter (parse / sérialisation / Y.Map « meta » / migration).
 *
 * Contrats vérifiés : round-trip, clés inconnues conservées intactes,
 * liste d'auteurs (bloc + fluide + scalaire), booléens, scalaires quotés
 * (`#RRGGBB`, `\today`), champ vidé → clé retirée ; lecture/écriture/
 * observation de la Y.Map `meta` ; migration atomique du bloc `---` hérité
 * vers la map (idempotence, meta déjà remplie, bloc vide, CRLF) ;
 * composition du markdown au rendu (`---\n…\n---\n` + corps, corps seul
 * sans YAML) — le serveur/worker reçoivent toujours le frontmatter en tête.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  applyYaml,
  composeMarkdown,
  emptyFields,
  migrateFrontmatter,
  parseFields,
  parseFieldsFromYaml,
  parseFrontmatter,
  quoteYaml,
  readYaml,
  serializeFrontmatter,
  serializeYaml,
  THEME_SLUGS,
  unwrapBlock,
  wrapBlock,
} from '../src/frontmatter';

/** Y.Text + Y.Map attachés à un Y.Doc (comme dans l'app — chemins transactionnels). */
function newDoc(): { ytext: Y.Text; meta: Y.Map<unknown> } {
  const ydoc = new Y.Doc();
  return { ytext: ydoc.getText('default'), meta: ydoc.getMap('meta') };
}

/** YAML interne (ce que la Y.Map `meta`, clé `yaml`, contient — sans délimiteurs). */
const YAML_INNER = [
  'title: Rapport annuel',
  'subtitle: Édition 2026',
  'author:',
  '  - Alice Martin',
  '  - Bob',
  'date: \\today',
  'institution: ENSIBS Vannes',
  'toc: true',
  'toc-depth: 2',
  'accent: \'#2456A6\'',
  'theme: sobre',
  'logo-header: true',
  'custom-key: garder-moi',
].join('\n');

/** Markdown hérité : bloc `---` en tête dans le texte (avant migration). */
const FIXTURE = `---
${YAML_INNER}
---

# Corps du document

Contenu.
`;

/** Document hérité minimal pour les tests de migration. */
const LEGACY = `---
title: Legacy
theme: sobre
---
# Corps legacy
`;

describe('frontmatter — parse', () => {
  it('parse un bloc complet (champs connus)', () => {
    const fields = parseFields(FIXTURE);
    expect(fields.title).toBe('Rapport annuel');
    expect(fields.subtitle).toBe('Édition 2026');
    expect(fields.authors).toEqual(['Alice Martin', 'Bob']);
    expect(fields.date).toBe('\\today');
    expect(fields.institution).toBe('ENSIBS Vannes');
    expect(fields.toc).toBe(true);
    expect(fields.tocDepth).toBe('2');
    expect(fields.accent).toBe('#2456A6');
    expect(fields.theme).toBe('sobre');
  });

  it('parse un YAML interne (sans délimiteurs) via parseFieldsFromYaml', () => {
    const fields = parseFieldsFromYaml(YAML_INNER);
    expect(fields.title).toBe('Rapport annuel');
    expect(fields.authors).toEqual(['Alice Martin', 'Bob']);
    expect(fields.theme).toBe('sobre');
    expect(parseFieldsFromYaml(null)).toEqual(emptyFields());
  });

  it('auteurs : liste fluide et scalaire simple', () => {
    const flow = '---\nauthor: [Alice, Bob]\n---\n\ncorps';
    expect(parseFields(flow).authors).toEqual(['Alice', 'Bob']);
    const single = '---\nauthor: Zola\n---\n';
    expect(parseFields(single).authors).toEqual(['Zola']);
  });

  it('booléens : true/false/yes/no acceptés', () => {
    const md = '---\ntoc: yes\nnumbersections: "false"\n---\n';
    const fields = parseFields(md);
    expect(fields.toc).toBe(true);
    expect(fields.numberSections).toBe(false);
  });

  it('pas de bloc → champs vides', () => {
    const fields = parseFields('# Seulement du corps\n');
    expect(fields).toEqual(emptyFields());
    expect(parseFrontmatter('# Corps').hasBlock).toBe(false);
  });

  it('registre de thèmes = dossiers worker/style/themes (contrat §5/§6)', () => {
    expect(THEME_SLUGS).toContain('default');
    expect(THEME_SLUGS).toContain('sobre');
  });
});

describe('frontmatter — sérialisation (round-trip via la Y.Map)', () => {
  it('conserve les clés inconnues ; round-trip champs → YAML → champs', () => {
    const fields = parseFields(FIXTURE);
    const yaml = serializeYaml(fields, YAML_INNER);
    expect(yaml).not.toBeNull();
    // Clés inconnues conservées intactes.
    expect(yaml).toContain('logo-header: true');
    expect(yaml).toContain('custom-key: garder-moi');
    // Le YAML interne ne porte PAS de délimiteurs (il vit dans la Y.Map).
    expect(yaml?.startsWith('---')).toBe(false);
    expect(yaml?.endsWith('---')).toBe(false);
    // Round-trip stable : re-parse == mêmes champs.
    expect(parseFieldsFromYaml(yaml)).toEqual(fields);
  });

  it('champ vidé → clé retirée du YAML', () => {
    const fields = parseFields(FIXTURE);
    fields.title = '   ';
    fields.institution = '';
    const yaml = serializeYaml(fields, YAML_INNER);
    expect(yaml).not.toBeNull();
    // Les autres champs sont préservés.
    expect(yaml).toContain('subtitle:');
    // Contrôle ligne à ligne (`subtitle:` contient `title:` en sous-chaîne).
    const lines = (yaml ?? '').split('\n');
    expect(lines.some((line) => line.startsWith('title:'))).toBe(false);
    expect(lines.some((line) => line.startsWith('institution:'))).toBe(false);
    expect(parseFieldsFromYaml(yaml).title).toBe('');
  });

  it('tous les champs vides + aucune clé inconnue → null (bloc supprimé)', () => {
    expect(serializeYaml(emptyFields(), 'title: X')).toBeNull();
  });

  it('création depuis un corps seul (meta vide) : YAML interne canonique', () => {
    const fields = emptyFields();
    fields.title = 'Nouveau titre';
    fields.authors = ['Alice'];
    fields.toc = true;
    const yaml = serializeYaml(fields, null);
    expect(yaml).toContain('title: Nouveau titre');
    expect(yaml).toContain('  - Alice');
    expect(yaml).toContain('toc: true');
    expect(parseFieldsFromYaml(yaml)).toEqual(fields);
  });

  it('serializeFrontmatter (variante markdown complet) reste compatible', () => {
    const fields = parseFields(FIXTURE);
    fields.title = 'Titre remplacé';
    const block = serializeFrontmatter(fields, FIXTURE);
    expect(block).not.toBeNull();
    expect(block?.startsWith('---\n')).toBe(true);
    expect(block).toContain('title: Titre remplacé');
    expect(block).not.toContain('Rapport annuel');
    expect(block).toContain('custom-key: garder-moi');
  });
});

describe('frontmatter — wrapBlock / unwrapBlock', () => {
  it('aller-retour exact des délimiteurs', () => {
    expect(wrapBlock('title: X')).toBe('---\ntitle: X\n---');
    expect(unwrapBlock('---\ntitle: X\n---')).toBe('title: X');
    expect(unwrapBlock(wrapBlock('a: 1\nb: 2')!)).toBe('a: 1\nb: 2');
  });

  it('vide / null → null', () => {
    expect(wrapBlock(null)).toBeNull();
    expect(wrapBlock('')).toBeNull();
    expect(wrapBlock('  \n \n')).toBeNull();
    expect(unwrapBlock(null)).toBeNull();
  });
});

describe('frontmatter — Y.Map « meta » (lecture / écriture / observation)', () => {
  it('applyYaml écrit puis supprime la clé `yaml` (atomique)', () => {
    const { meta } = newDoc();
    applyYaml(meta, 'title: X');
    expect(meta.get('yaml')).toBe('title: X');
    expect(readYaml(meta)).toBe('title: X');
    applyYaml(meta, null);
    expect(meta.has('yaml')).toBe(false);
    expect(readYaml(meta)).toBeNull();
  });

  it('readYaml : clé absente, non-texte ou blanche → null', () => {
    const { meta } = newDoc();
    expect(readYaml(meta)).toBeNull();
    applyYaml(meta, '   ');
    // applyYaml normalise : une valeur blanche supprime la clé.
    expect(meta.has('yaml')).toBe(false);
    meta.set('yaml', '   ');
    expect(readYaml(meta)).toBeNull();
    meta.set('yaml', 42);
    expect(readYaml(meta)).toBeNull();
  });
});

describe('frontmatter — migrateFrontmatter (documents hérités)', () => {
  it('bloc `---` en tête + meta vide → map remplie, corps nettoyé', () => {
    const { ytext, meta } = newDoc();
    ytext.insert(0, FIXTURE);
    expect(migrateFrontmatter(ytext, meta)).toBe(true);
    // Le bloc interne (sans délimiteurs) vit dans la Y.Map.
    expect(readYaml(meta)).toBe(YAML_INNER);
    // Le corps ne contient plus le bloc (saut de ligne suivant emporté).
    expect(ytext.toString()).toBe('\n# Corps du document\n\nContenu.\n');
    expect(ytext.toString().startsWith('---')).toBe(false);
    // Les champs se relisent depuis la map.
    expect(parseFieldsFromYaml(readYaml(meta)).title).toBe('Rapport annuel');
  });

  it('migration sans ligne blanche : corps strictement nettoyé', () => {
    const { ytext, meta } = newDoc();
    ytext.insert(0, LEGACY);
    expect(migrateFrontmatter(ytext, meta)).toBe(true);
    expect(readYaml(meta)).toBe('title: Legacy\ntheme: sobre');
    expect(ytext.toString()).toBe('# Corps legacy\n');
  });

  it('idempotence : un second appel ne fait rien', () => {
    const { ytext, meta } = newDoc();
    ytext.insert(0, LEGACY);
    expect(migrateFrontmatter(ytext, meta)).toBe(true);
    const after = ytext.toString();
    const yamlAfter = readYaml(meta);
    expect(migrateFrontmatter(ytext, meta)).toBe(false);
    expect(ytext.toString()).toBe(after);
    expect(readYaml(meta)).toBe(yamlAfter);
  });

  it('meta déjà remplie + bloc subsistant (pair ancien) : bloc LAISSÉ, pas de doublon', () => {
    const { ytext, meta } = newDoc();
    applyYaml(meta, 'title: Déjà en place');
    ytext.insert(0, LEGACY);
    // Comportement sûr documenté : ni copie (pas de doublon/écrasement),
    // ni retrait (on ne se bat pas avec un pair ancien qui édite la tête).
    expect(migrateFrontmatter(ytext, meta)).toBe(false);
    expect(ytext.toString()).toBe(LEGACY);
    expect(readYaml(meta)).toBe('title: Déjà en place');
  });

  it('bloc vide (deux `---` décoratifs) : laissé dans le texte', () => {
    const { ytext, meta } = newDoc();
    ytext.insert(0, '---\n\n---\n');
    expect(migrateFrontmatter(ytext, meta)).toBe(false);
    expect(ytext.toString()).toBe('---\n\n---\n');
    expect(readYaml(meta)).toBeNull();
  });

  it('CRLF : délimiteurs Windows gérés', () => {
    const { ytext, meta } = newDoc();
    ytext.insert(0, '---\r\ntitle: CRLF\r\n---\r\n# Corps\r\n');
    expect(migrateFrontmatter(ytext, meta)).toBe(true);
    expect(readYaml(meta)).toBe('title: CRLF');
    expect(ytext.toString()).toBe('# Corps\r\n');
  });

  it('pas de bloc (corps seul) : aucun effet', () => {
    const { ytext, meta } = newDoc();
    ytext.insert(0, '# Corps\n\n---\n\nPas un frontmatter.\n');
    expect(migrateFrontmatter(ytext, meta)).toBe(false);
    expect(ytext.toString()).toBe('# Corps\n\n---\n\nPas un frontmatter.\n');
    expect(readYaml(meta)).toBeNull();
  });
});

describe('frontmatter — composeMarkdown (markdown envoyé au rendu)', () => {
  it('avec YAML : délimiteurs exacts `---\\n…\\n---\\n` + corps', () => {
    expect(composeMarkdown('title: X', '# Corps')).toBe('---\ntitle: X\n---\n# Corps');
    expect(composeMarkdown('title: X\ntheme: sobre', '# Corps')).toBe(
      '---\ntitle: X\ntheme: sobre\n---\n# Corps',
    );
  });

  it('sans YAML (null / vide / blanc) : corps seul', () => {
    expect(composeMarkdown(null, '# Corps')).toBe('# Corps');
    expect(composeMarkdown('', '# Corps')).toBe('# Corps');
    expect(composeMarkdown('  \n ', '# Corps')).toBe('# Corps');
  });

  it('le markdown composé se re-parse en champs égaux (round-trip rendu)', () => {
    const composed = composeMarkdown(YAML_INNER, '# Corps du document\n');
    expect(parseFields(composed).title).toBe('Rapport annuel');
    expect(parseFields(composed).theme).toBe('sobre');
    // Le bloc composé est bien le PREMIER bloc du document.
    expect(parseFrontmatter(composed).hasBlock).toBe(true);
    expect(composed.indexOf('\n---\n')).toBeGreaterThan(0);
  });
});

describe('frontmatter — quoteYaml', () => {
  it('scalaire sûr → nu', () => {
    expect(quoteYaml('Rapport 2026')).toBe('Rapport 2026');
    expect(quoteYaml('sobre')).toBe('sobre');
  });

  it('mots réservés YAML → quotés', () => {
    expect(quoteYaml('true')).toBe("'true'");
    expect(quoteYaml('null')).toBe("'null'");
  });

  it('#RRGGBB et \\today → quotés (lues telles quelles par pandoc)', () => {
    expect(quoteYaml('#2456A6')).toBe(`'#2456A6'`);
    expect(quoteYaml('\\today')).toBe('"\\\\today"');
    // Le double-quotement YAML déescape bien en \today.
    expect(quoteYaml('\\today')).toContain('\\\\today');
  });

  it('apostrophes et guillemets', () => {
    expect(quoteYaml("rapport d'Alice")).toBe(`'rapport d''Alice'`);
    expect(quoteYaml('dit "bonjour"')).toBe(`'dit "bonjour"'`);
  });
});