/**
 * Tests du drawer « Partager » (exigence utilisateur 2026-12-24 : « ouvrir le
 * partage dans un volet comme pour l'entête yaml et non pas charger une page
 * entière ») :
 *  - `ShareDrawer` : overlay + volet, titre du projet chargé (SharePanel),
 *    fermeture par le bouton « Fermer » ET par clic sur l'overlay ;
 *  - le lien PROFOND `/share/:id` conserve le même contenu (SharePanel est la
 *    source de vérité unique — la refonte ne casse pas la page existante).
 *
 * API mockée, MemoryRouter + AuthProvider réel — même pattern que
 * projects.test.tsx / theme.test.tsx.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    me: vi.fn(),
    getProject: vi.fn(),
    listShares: vi.fn(),
    listMembers: vi.fn(),
    // UserPicker (ajout de membre) — jamais déclenché ici, mocké par sécurité.
    searchUsers: vi.fn(),
  },
}));

import { api } from '../src/api';
import { AuthProvider } from '../src/auth';
import { ShareDrawer } from '../src/components/ShareDrawer';
import { ShareManagePage } from '../src/pages/ShareManagePage';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const USER = { id: 'u-1', email: 'a@b.c', pseudo: 'Alice', isAdmin: false };
const PROJECT = {
  id: PROJECT_ID,
  name: 'Mon projet',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  ownerPseudo: 'Alice',
  myRole: 'owner' as const,
};

function renderWithAuth(ui: ReactElement) {
  return render(<AuthProvider>{ui}</AuthProvider>);
}

beforeEach(() => {
  vi.mocked(api.me).mockReset().mockResolvedValue(USER);
  vi.mocked(api.getProject).mockReset().mockResolvedValue(PROJECT);
  vi.mocked(api.listShares).mockReset().mockResolvedValue([]);
  vi.mocked(api.listMembers).mockReset().mockResolvedValue([]);
  vi.mocked(api.searchUsers).mockReset().mockResolvedValue({ items: [] });
});

describe('ShareDrawer (volet « Partager » de la page document)', () => {
  it('ouvre un volet avec le contenu de gestion (pas une page entière)', async () => {
    const onClose = vi.fn();
    renderWithAuth(
      <MemoryRouter>
        <ShareDrawer projectId={PROJECT_ID} onClose={onClose} />
      </MemoryRouter>,
    );

    // Le volet est présent immédiatement (overlay + dialog).
    expect(screen.getByTestId('share-overlay')).toBeTruthy();
    expect(screen.getByTestId('share-panel')).toBeTruthy();

    // SharePanel a chargé le projet et affiche sa gestion.
    await waitFor(() => expect(api.getProject).toHaveBeenCalledWith(PROJECT_ID));
    expect(screen.getByTestId('share-panel-title').textContent).toBe('Partages — Mon projet');
    // Propriétaire : la section membres est visible.
    expect(screen.getByTestId('members-section')).toBeTruthy();
  });

  it('fermeture : bouton « Fermer » et clic sur l\'overlay appellent onClose', async () => {
    const onClose = vi.fn();
    renderWithAuth(
      <MemoryRouter>
        <ShareDrawer projectId={PROJECT_ID} onClose={onClose} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(api.getProject).toHaveBeenCalledWith(PROJECT_ID));

    fireEvent.click(screen.getByRole('button', { name: /Fermer/ }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('share-overlay'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ShareManagePage (/share/:id — lien profond conservé)', () => {
  it('la page charge le même panneau de gestion', async () => {
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={[`/share/${PROJECT_ID}`]}>
          <Routes>
            <Route path="/share/:id" element={<ShareManagePage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );

    await waitFor(() => expect(api.getProject).toHaveBeenCalledWith(PROJECT_ID));
    expect(screen.getByTestId('share-panel-title').textContent).toBe('Partages — Mon projet');
    expect(screen.getByTestId('members-section')).toBeTruthy();
  });
});