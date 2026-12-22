/**
 * UserPicker — champ email à suggestions (ajout de membre, 2026-12-22) :
 *  - < 3 caractères → AUCUN appel et pas de liste ;
 *  - ≥ 3 caractères → appel débounced à /api/users/search, liste affichée ;
 *  - clic (ou Entrée) sur une suggestion → son email remplit le champ ;
 *  - les ids exclus (soi-même, membres actuels) sont masqués ;
 *  - Échap ferme la liste ; le refus réseau ne casse pas la saisie manuelle.
 *
 * API mockée — même pattern que projects.test.tsx.
 */

import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    searchUsers: vi.fn(),
  },
}));

import { api } from '../src/api';
import { UserPicker, USER_PICKER_MIN_CHARS } from '../src/components/UserPicker';

const ALICE = { id: 'u-alice', email: 'alice@exemple.fr', pseudo: 'Alice' };
const BOB = { id: 'u-bob', email: 'bob@exemple.fr', pseudo: 'Bobby' };
const CAROL = { id: 'u-carol', email: 'carol@exemple.fr', pseudo: 'Carol' };

/** Harnais CONTRÔLÉ : la valeur saisie est propagée (comme dans un formulaire). */
function Harness({ onChange, ...rest }: Partial<React.ComponentProps<typeof UserPicker>> = {}) {
  const [value, setValue] = useState('');
  return (
    <UserPicker
      value={value}
      onChange={(email) => {
        setValue(email);
        onChange?.(email);
      }}
      {...rest}
    />
  );
}

function renderPicker(props: Partial<React.ComponentProps<typeof UserPicker>> = {}) {
  const onChange = vi.fn();
  const utils = render(<Harness onChange={onChange} {...props} />);
  return { onChange, ...utils };
}

/** Tape `text` puis attend le debounce (250 ms) et l'appel mocké. */
async function typeAndWait(input: HTMLElement, text: string): Promise<void> {
  fireEvent.change(input, { target: { value: text } });
  await waitFor(() => expect(api.searchUsers).toHaveBeenCalled());
}

beforeEach(() => {
  vi.mocked(api.searchUsers).mockReset();
});

describe('UserPicker', () => {
  it('sous 3 caractères : aucun appel, aucune liste', async () => {
    const { getByTestId } = renderPicker();
    fireEvent.change(getByTestId('user-picker-input'), { target: { value: 'al' } });
    // Laisse passer le délai du debounce : toujours aucun appel.
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(api.searchUsers).not.toHaveBeenCalled();
    expect(screen.queryByTestId('user-picker-list')).toBeNull();
  });

  it('3 caractères : recherche puis liste des correspondances', async () => {
    vi.mocked(api.searchUsers).mockResolvedValue({ items: [ALICE, BOB] });
    const { getByTestId } = renderPicker();
    await typeAndWait(getByTestId('user-picker-input'), 'ali');

    await waitFor(() => expect(api.searchUsers).toHaveBeenCalledWith('ali', expect.anything()));
    const list = await screen.findByTestId('user-picker-list');
    expect(within(list).getByText('Alice')).toBeTruthy();
    expect(within(list).getByText('Bobby')).toBeTruthy();
    expect(within(list).getByText('alice@exemple.fr')).toBeTruthy();
  });

  it('clic sur une suggestion : l’email remplit le champ', async () => {
    vi.mocked(api.searchUsers).mockResolvedValue({ items: [ALICE, BOB] });
    const { onChange, getByTestId } = renderPicker();
    await typeAndWait(getByTestId('user-picker-input'), 'bob');

    const option = await screen.findByTestId(`user-picker-${BOB.id}`);
    fireEvent.mouseDown(option);

    expect(onChange).toHaveBeenCalledWith('bob@exemple.fr');
    await waitFor(() => expect(screen.queryByTestId('user-picker-list')).toBeNull());
  });

  it('flèches + Entrée : la suggestion active est choisie', async () => {
    vi.mocked(api.searchUsers).mockResolvedValue({ items: [ALICE, BOB] });
    const { onChange, getByTestId } = renderPicker();
    const input = getByTestId('user-picker-input');
    await typeAndWait(input, 'ali');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // Alice → Bobby
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('bob@exemple.fr');
  });

  it('Échap ferme la liste', async () => {
    vi.mocked(api.searchUsers).mockResolvedValue({ items: [ALICE] });
    const { getByTestId } = renderPicker();
    const input = getByTestId('user-picker-input');
    await typeAndWait(input, 'ali');
    await screen.findByTestId('user-picker-list');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('user-picker-list')).toBeNull();
  });

  it('ids exclus masqués (soi-même et membres actuels)', async () => {
    vi.mocked(api.searchUsers).mockResolvedValue({ items: [ALICE, BOB, CAROL] });
    renderPicker({ excludeIds: [ALICE.id, CAROL.id] });
    await typeAndWait(screen.getByTestId('user-picker-input'), 'ali');

    const list = await screen.findByTestId('user-picker-list');
    expect(within(list).queryByText('Alice')).toBeNull();
    expect(within(list).queryByText('Carol')).toBeNull();
    expect(within(list).getByText('Bobby')).toBeTruthy();
  });

  it('refus réseau : pas de liste, la saisie manuelle reste possible', async () => {
    vi.mocked(api.searchUsers).mockRejectedValue(new Error('réseau'));
    const { onChange, getByTestId } = renderPicker();
    await typeAndWait(getByTestId('user-picker-input'), 'ali');

    await waitFor(() => expect(api.searchUsers).toHaveBeenCalled());
    expect(screen.queryByTestId('user-picker-list')).toBeNull();
    // La saisie continue de fonctionner normalement.
    fireEvent.change(getByTestId('user-picker-input'), { target: { value: 'x@y.z' } });
    expect(onChange).toHaveBeenCalledWith('x@y.z');
  });

  it('le seuil minimal est bien de 3 caractères (contrat produit)', () => {
    expect(USER_PICKER_MIN_CHARS).toBe(3);
  });
});