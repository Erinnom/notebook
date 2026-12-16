/**
 * Tests du frontmatter (parse / sérialisation / écriture Y.Text).
 *
 * Contrats vérifiés : round-trip, clés inconnues conservées intactes,
 * liste d'auteurs (bloc + fluide + scalaire), booléens, scalaires quotés
 * (`#RRGGBB`, `\today`), champ vidé → clé retirée, création/suppression du
 * bloc via applyFrontmatter (opération atomique en tête du document).
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

/** Y.Text attaché à un Y.Doc (comme dans l'app — chemin transactionnel). */
function newText(): Y.Text {
  const ydoc = new Y.Doc();
  return ydoc.getText('default');
}

import {
  applyFrontmatter,
  emptyFields,
  parseFields,
  parseFrontmatter,
  quoteYaml,
  serializeFrontmatter,
  THEME_SLUGS,
} from '../src/frontmatter';

const FIXTURE = `---
title: Rapport annuel
subtitle: Édition 2026
author:
  - Alice Martin
  - Bob
date: \\today
institution: ENSIBS Vannes
toc: true
toc-depth: 2
accent: '#2456A6'
theme: sobre
logo-header: true
custom-key: garder-moi
---

# Corps du document

Contenu.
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

describe('frontmatter — sérialisation (round-trip)', () => {
  it('conserve les clés inconnues et le corps du document', () => {
    const fields = parseFields(FIXTURE);
    const block = serializeFrontmatter(fields, FIXTURE);
    expect(block).not.toBeNull();
    // Clés inconnues conservées intactes.
    expect(block).toContain('logo-header: true');
    expect(block).toContain('custom-key: garder-moi');
    // Corps conservé par applyFrontmatter (la sérialisation ne porte que le bloc).
    const ytext = newText();
    ytext.insert(0, FIXTURE);
    applyFrontmatter(ytext, block);
    expect(ytext.toString()).toContain('# Corps du document');
    expect(ytext.toString()).toContain('custom-key: garder-moi');
    // Round-trip stable : re-parse == mêmes champs.
    expect(parseFields(ytext.toString())).toEqual(fields);
  });

  it('champ vidé → clé retirée du YAML', () => {
    const fields = parseFields(FIXTURE);
    fields.title = '   ';
    fields.institution = '';
    const block = serializeFrontmatter(fields, FIXTURE);
    expect(block).not.toBeNull();
    // Les autres champs sont préservés.
    expect(block).toContain('subtitle:');
    // Contrôle ligne à ligne (`subtitle:` contient `title:` en sous-chaîne).
    const lines = (block ?? '').split('\n');
    expect(lines.some((line) => line.startsWith('title:'))).toBe(false);
    expect(lines.some((line) => line.startsWith('institution:'))).toBe(false);
    expect(parseFields(block ?? '').title).toBe('');
  });

  it('tous les champs vides + aucune clé inconnue → bloc supprimé (null)', () => {
    const block = serializeFrontmatter(emptyFields(), '---\ntitle: X\n---\n\ncorps');
    expect(block).toBeNull();
  });

  it('crée le bloc en tête si absent, corps intact', () => {
    const fields = emptyFields();
    fields.title = 'Nouveau titre';
    fields.authors = ['Alice'];
    fields.toc = true;
    const ytext = newText();
    ytext.insert(0, '# Bonjour\n');
    applyFrontmatter(ytext, serializeFrontmatter(fields, ytext.toString()));
    const result = ytext.toString();
    expect(result.startsWith('---\n')).toBe(true);
    expect(result).toContain('title: Nouveau titre');
    expect(result).toContain('  - Alice');
    expect(result).toContain('toc: true');
    expect(result).toContain('# Bonjour\n');
    expect(parseFields(result).title).toBe('Nouveau titre');
  });

  it('remplace le bloc existant en conservant le corps', () => {
    const fields = parseFields(FIXTURE);
    fields.title = 'Titre remplacé';
    const ytext = newText();
    ytext.insert(0, FIXTURE);
    applyFrontmatter(ytext, serializeFrontmatter(fields, FIXTURE));
    const result = ytext.toString();
    expect(result).toContain('title: Titre remplacé');
    expect(result).not.toContain('Rapport annuel');
    expect(result).toContain('# Corps du document');
  });

  it('suppression du bloc (null) : corps intact, sans newline orphelin', () => {
    const ytext = newText();
    ytext.insert(0, '---\ntitle: X\n---\n# Corps');
    applyFrontmatter(ytext, null);
    expect(ytext.toString()).toBe('# Corps');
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