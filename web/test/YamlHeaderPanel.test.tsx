/**
 * Test du panneau « En-tête YAML » (jsdom) : le panneau reflète l'état
 * courant du document (YAML interne de la Y.Map `meta`, SANS délimiteurs),
 * et « Appliquer » transmet les champs édités au parent (qui sérialise +
 * écrit dans la Y.Map — le texte de l'éditeur n'est pas touché).
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { YamlHeaderPanel } from '../src/components/YamlHeaderPanel';

/** YAML interne (clé `yaml` de la Y.Map `meta`) — sans délimiteurs `---`. */
const YAML = `title: Rapport annuel
author:
  - Alice Martin
  - Bob
toc: true
theme: sobre
custom-key: garder-moi`;

describe('YamlHeaderPanel', () => {
  it('reflète le YAML interne courant dans les champs', () => {
    render(<YamlHeaderPanel yaml={YAML} onClose={() => undefined} onSave={() => undefined} />);
    const titre = document.getElementById('yaml-title') as HTMLInputElement;
    expect(titre.value).toBe('Rapport annuel');
    const auteurs = document.getElementById('yaml-authors') as HTMLTextAreaElement;
    expect(auteurs.value).toBe('Alice Martin\nBob');
    const toc = document.getElementById('yaml-toc') as HTMLInputElement;
    expect(toc.checked).toBe(true);
    const theme = document.getElementById('yaml-theme') as HTMLSelectElement;
    expect(theme.value).toBe('sobre');
  });

  it('yaml null → champs vides (document sans paramètre)', () => {
    render(<YamlHeaderPanel yaml={null} onClose={() => undefined} onSave={() => undefined} />);
    const titre = document.getElementById('yaml-title') as HTMLInputElement;
    expect(titre.value).toBe('');
    const toc = document.getElementById('yaml-toc') as HTMLInputElement;
    expect(toc.checked).toBe(false);
  });

  it('« Appliquer » transmet les champs édités (auteurs nettoyés)', () => {
    const onSave = vi.fn();
    render(<YamlHeaderPanel yaml={YAML} onClose={() => undefined} onSave={onSave} />);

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

  it('« Page de garde » : case à cocher du groupe Structure (titlepage)', () => {
    // Défaut décochée (document sans `titlepage:`).
    const { container: vierge } = render(
      <YamlHeaderPanel yaml={YAML} onClose={() => undefined} onSave={() => undefined} />,
    );
    const titlepage = vierge.querySelector('#yaml-titlepage') as HTMLInputElement;
    expect(titlepage.checked).toBe(false);
    expect(titlepage.closest('fieldset')?.querySelector('legend')?.textContent).toBe('Structure');

    // YAML porteur de `titlepage: true` → case cochée (reflet de l'état).
    const { container: porteur } = render(
      <YamlHeaderPanel yaml={'title: X\ntitlepage: true'} onClose={() => undefined} onSave={() => undefined} />,
    );
    expect((porteur.querySelector('#yaml-titlepage') as HTMLInputElement).checked).toBe(true);

    // L'activation est transmise au parent via « Appliquer ».
    const onSave = vi.fn();
    const { container } = render(<YamlHeaderPanel yaml={YAML} onClose={() => undefined} onSave={onSave} />);
    fireEvent.click(container.querySelector('#yaml-titlepage') as HTMLInputElement);
    fireEvent.click(container.querySelector('[data-testid="yaml-apply"]') as HTMLElement);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].titlepage).toBe(true);
  });

  it('resynchronisation : le yaml changeant ailleurs met à jour le draft (non modifié)', async () => {
    const { rerender } = render(
      <YamlHeaderPanel yaml={YAML} onClose={() => undefined} onSave={() => undefined} />,
    );
    expect((document.getElementById('yaml-title') as HTMLInputElement).value).toBe('Rapport annuel');
    // Un pair distant (ou la migration) change les paramètres : resync.
    rerender(
      <YamlHeaderPanel yaml={'title: Pair distant\ntheme: default'} onClose={() => undefined} onSave={() => undefined} />,
    );
    expect((document.getElementById('yaml-title') as HTMLInputElement).value).toBe('Pair distant');
    expect((document.getElementById('yaml-theme') as HTMLSelectElement).value).toBe('default');
  });

  it('Fermer déclenche onClose (overlay et bouton)', () => {
    const onClose = vi.fn();
    render(<YamlHeaderPanel yaml={YAML} onClose={onClose} onSave={() => undefined} />);
    fireEvent.click(screen.getByTestId('yaml-overlay'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Fermer'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});