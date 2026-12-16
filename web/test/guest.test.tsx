/**
 * Tests de la page invité (`/s/:token`) — REST et provider mockés,
 * rendu réel sous MemoryRouter (éditeur CodeMirror réel inclus).
 *
 * Couvre : résolution du lien (404/410), formulaire de join, rôle read →
 * lecture seule + bandeau, provider créé avec jeton/pseudo, rendu invité
 * démarré avec le pseudo.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    resolveShare: vi.fn(),
    guestStartRender: vi.fn(),
    guestRenderStatus: vi.fn(),
  },
}));

vi.mock('../src/collab/provider', () => ({
  createCollabProvider: vi.fn(() => ({
    on: vi.fn(),
    off: vi.fn(),
    destroy: vi.fn(),
  })),
}));

import { api } from '../src/api';
import { ApiError } from '../src/api/client';
import { createCollabProvider } from '../src/collab/provider';
import { GuestPage } from '../src/pages/GuestPage';

function renderGuest(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      {/* Route réelle : `useParams()` a besoin d'un match pour lire `:token`. */}
      <Routes>
        <Route path="/s/:token" element={<GuestPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(api.resolveShare).mockReset();
  vi.mocked(api.guestStartRender).mockReset();
  vi.mocked(api.guestRenderStatus).mockReset();
  // Le factory vi.mock survit aux tests : on vide l'historique (implémentation conservée).
  vi.mocked(createCollabProvider).mockClear();
  vi.mocked(api.guestStartRender).mockResolvedValue({
    jobId: 'g-job',
    status: 'queued',
    reused: false,
  });
  vi.mocked(api.guestRenderStatus).mockResolvedValue({ jobId: 'g-job', status: 'running' });
});

describe('GuestPage', () => {
  it('résout le lien et rejoint en lecture seule (rôle read, pseudo en query)', async () => {
    vi.mocked(api.resolveShare).mockResolvedValue({
      documentId: 'doc-1',
      title: 'Doc partagé',
      role: 'read',
    });
    const { container } = renderGuest('/s/tok-abc?pseudo=Alice');

    await waitFor(() => expect(screen.getByText('Doc partagé')).toBeTruthy());
    expect(api.resolveShare).toHaveBeenCalledWith('tok-abc', expect.anything());
    expect(screen.getByText(/Lecture seule · invité : Alice/)).toBeTruthy();

    // Éditeur en lecture seule (role=read).
    const content = container.querySelector('.cm-content');
    expect(content?.getAttribute('contenteditable')).not.toBe('true');

    // Provider créé avec le jeton, le document et le pseudo.
    expect(createCollabProvider).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-1', token: 'tok-abc', pseudo: 'Alice' }),
    );

    // Rendu invité démarré via /api/s/{token}/render avec le pseudo.
    await waitFor(() =>
      expect(api.guestStartRender).toHaveBeenCalledWith(
        'tok-abc',
        expect.objectContaining({ format: 'html', pseudo: 'Alice' }),
        expect.anything(),
      ),
    );
  });

  it('formulaire de join sans pseudo, puis écriture (rôle write)', async () => {
    vi.mocked(api.resolveShare).mockResolvedValue({
      documentId: 'doc-2',
      title: 'Doc ouvert',
      role: 'write',
    });
    const { container } = renderGuest('/s/tok-xyz');

    await waitFor(() => expect(container.querySelector('#guest-pseudo')).toBeTruthy());
    expect(screen.getByText(/lecture et écriture/)).toBeTruthy();
    expect(createCollabProvider).not.toHaveBeenCalled();

    const input = container.querySelector<HTMLInputElement>('#guest-pseudo');
    fireEvent.change(input!, { target: { value: 'Bob' } });
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() =>
      expect(screen.getByText(/Lecture \+ écriture · invité : Bob/)).toBeTruthy(),
    );
    const content = container.querySelector('.cm-content');
    expect(content?.getAttribute('contenteditable')).toBe('true');
    expect(createCollabProvider).toHaveBeenCalledWith(
      expect.objectContaining({ pseudo: 'Bob', token: 'tok-xyz', documentId: 'doc-2' }),
    );
  });

  it('paramètres hors du texte : le corps édité ne porte plus `---`, le rendu compose le frontmatter', async () => {
    vi.mocked(api.resolveShare).mockResolvedValue({
      documentId: 'doc-3',
      title: 'Doc paramétrable',
      role: 'write',
    });
    const { container } = renderGuest('/s/tok-write');
    await waitFor(() => expect(container.querySelector('#guest-pseudo')).toBeTruthy());
    fireEvent.change(container.querySelector<HTMLInputElement>('#guest-pseudo')!, {
      target: { value: 'Zoe' },
    });
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy());

    // Corps saisi dans l'éditeur (chaîne Yjs réelle du bundle).
    const view = EditorView.findFromDOM(container.querySelector('.cm-editor')!);
    expect(view).not.toBeNull();
    view!.dispatch({ changes: { from: 0, insert: '# Rapport Zoe\n\nContenu.\n' } });
    await waitFor(() =>
      expect(container.querySelector('.cm-content')?.textContent).toContain('Rapport Zoe'),
    );

    // Panneau « En-tête YAML » : titre + Appliquer.
    fireEvent.click(screen.getByTestId('open-yaml-panel'));
    const titre = document.getElementById('yaml-title') as HTMLInputElement;
    fireEvent.change(titre, { target: { value: 'Rapport Zoe' } });
    fireEvent.click(screen.getByTestId('yaml-apply'));

    // Non-régression : le paramètre N'EST PAS écrit dans le texte de
    // l'éditeur — le corps ne contient ni `title:`, ni délimiteur `---` en tête.
    await waitFor(() => {
      const editorText = container.querySelector('.cm-content')?.textContent ?? '';
      expect(editorText).toContain('# Rapport Zoe');
      expect(editorText).not.toContain('title:');
      expect(editorText.trimStart().startsWith('---')).toBe(false);
    });

    // Le markdown envoyé au rendu COMPOSE le frontmatter en tête (le
    // server/worker ne changent pas : ils reçoivent `---\n…\n---\n` + corps).
    await waitFor(() =>
      expect(api.guestStartRender).toHaveBeenCalledWith(
        'tok-write',
        expect.objectContaining({
          format: 'html',
          markdown: '---\ntitle: Rapport Zoe\n---\n# Rapport Zoe\n\nContenu.\n',
        }),
        expect.anything(),
      ),
    );
  });

  it('gère un lien introuvable (404)', async () => {
    vi.mocked(api.resolveShare).mockRejectedValue(
      new ApiError(404, 'not_found', 'Lien introuvable ou expiré.'),
    );
    renderGuest('/s/tok-mort');
    await waitFor(() => expect(screen.getByText('Lien introuvable ou expiré.')).toBeTruthy());
    expect(screen.getByText(/Demandez au propriétaire/)).toBeTruthy();
    expect(createCollabProvider).not.toHaveBeenCalled();
  });

  it('gère un lien expiré ou révoqué (410)', async () => {
    vi.mocked(api.resolveShare).mockRejectedValue(
      new ApiError(410, 'share_expired', 'Lien expiré ou révoqué.'),
    );
    renderGuest('/s/tok-fini');
    await waitFor(() => expect(screen.getByText('Lien expiré ou révoqué.')).toBeTruthy());
  });
});