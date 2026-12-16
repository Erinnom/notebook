/**
 * Test du panneau « En-tête YAML » (jsdom) : le panneau reflète l'état
 * courant du document (frontmatter parsé), et « Appliquer » transmet les
 * champs édités au parent (qui sérialise + écrit dans le Y.Text).
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { YamlHeaderPanel } from '../src/components/YamlHeaderPanel';

const MARKDOWN = `---
title: Rapport annuel
author:
  - Alice Martin
  - Bob
toc: true
theme: sobre
custom-key: garder-moi
---

# Corps
`;

describe('YamlHeaderPanel', () => {
  it('reflète le frontmatter courant dans les champs', () => {
    render(<YamlHeaderPanel markdown={MARKDOWN} onClose={() => undefined} onSave={() => undefined} />);
    const titre = document.getElementById('yaml-title') as HTMLInputElement;
    expect(titre.value).toBe('Rapport annuel');
    const auteurs = document.getElementById('yaml-authors') as HTMLTextAreaElement;
    expect(auteurs.value).toBe('Alice Martin\nBob');
    const toc = document.getElementById('yaml-toc') as HTMLInputElement;
    expect(toc.checked).toBe(true);
    const theme = document.getElementById('yaml-theme') as HTMLSelectElement;
    expect(theme.value).toBe('sobre');
  });

  it('« Appliquer » transmet les champs édités (auteurs nettoyés)', () => {
    const onSave = vi.fn();
    render(<YamlHeaderPanel markdown={MARKDOWN} onClose={() => undefined} onSave={onSave} />);

    const titre = document.getElementById('yaml-title') as HTMLInputElement;
    fireEvent.change(titre, { target: { value: 'Nouveau titre' } });
    const auteurs = document.getElementById('yaml-authors') as HTMLTextAreaElement;
    fireEvent.change(auteurs, { target: { value: '  Claire  \n\nZola\n' } });
    const toc = document.getElementById('yaml-toc') as HTMLInputElement;
    fireEvent.click(toc);

    fireEvent.click(screen.getByTestId('yaml-apply'));

    expect(onSave).toHaveBeenCalledTimes(1);
    const fields = onSave.mock.calls[0]![0];
    expect(fields.title).toBe('Nouveau titre');
    expect(fields.authors).toEqual(['Claire', 'Zola']);
    expect(fields.toc).toBe(false);
    expect(fields.theme).toBe('sobre');
  });

  it('Fermer déclenche onClose (overlay et bouton)', () => {
    const onClose = vi.fn();
    render(<YamlHeaderPanel markdown={MARKDOWN} onClose={onClose} onSave={() => undefined} />);
    fireEvent.click(screen.getByTestId('yaml-overlay'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Fermer'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});