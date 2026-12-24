/**
 * Tests DocPage (`/doc/:id`) — bugs post-V1.1.0 corrigés le 2026-12-24 :
 *  1. rôle EFFECTIF (`myRole`) : un membre « write »/« manage » ÉCRIT même
 *     sans être le `ownerId` du document (avant : seule comparaison
 *     `ownerId !== user.id` → lecture seule abusive) ;
 *  2. « Partager » ouvre un DRAWER (volet) — plus de chargement de page ;
 *  3. passage rapide → fidèle : le PDF se charge TOUT SEUL (le bouton
 *     « Relancer le rendu PDF » ne sert qu'au rafraîchissement).
 *
 * REST + provider mockés, éditeur CodeMirror réel — même pattern que
 * guest.test.tsx.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    me: vi.fn(),
    getDocument: vi.fn(),
    startRender: vi.fn(),
    renderStatus: vi.fn(),
    // TreeSidebar (sections Documents + Images).
    listDocuments: vi.fn(),
    listDocumentAssets: vi.fn(),
    fetchAssetImage: vi.fn(),
    // Gestion du partage dans le drawer (SharePanel).
    getProject: vi.fn(),
    listShares: vi.fn(),
    listMembers: vi.fn(),
    searchUsers: vi.fn(),
    spellcheck: vi.fn(),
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
import { AuthProvider } from '../src/auth';
import { createCollabProvider } from '../src/collab/provider';
import { DocPage } from '../src/pages/DocPage';

const USER = { id: 'u-1', email: 'a@b.c', pseudo: 'Alice', isAdmin: false };
const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

/** Document écrit par AUTRUI (ownerId ≠ Alice) dans son projet. */
function foreignDoc(myRole: 'owner' | 'read' | 'write' | 'manage') {
  return {
    id: DOC_ID,
    title: 'Doc partagé',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ownerId: 'u-2',
    projectId: PROJECT_ID,
    myRole,
    shareCount: 0,
    latestPdfJobId: null,
  };
}

function renderDoc() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[`/doc/${DOC_ID}`]}>
        <Routes>
          <Route path="/doc/:id" element={<DocPage />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.me).mockReset().mockResolvedValue(USER);
  vi.mocked(api.getDocument).mockReset();
  vi.mocked(api.startRender).mockReset().mockResolvedValue({
    jobId: 'j-1',
    status: 'queued',
    reused: false,
  });
  vi.mocked(api.renderStatus).mockReset().mockResolvedValue({ jobId: 'j-1', status: 'running' });
  vi.mocked(api.listDocuments).mockReset().mockResolvedValue({ items: [] });
  vi.mocked(api.listDocumentAssets).mockReset().mockResolvedValue([]);
  vi.mocked(api.fetchAssetImage).mockReset();
  vi.mocked(api.getProject).mockReset().mockResolvedValue({
    id: PROJECT_ID,
    name: 'Projet',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ownerPseudo: 'Bob',
    myRole: 'manage',
  });
  vi.mocked(api.listShares).mockReset().mockResolvedValue([]);
  vi.mocked(api.listMembers).mockReset().mockResolvedValue([]);
  vi.mocked(api.searchUsers).mockReset().mockResolvedValue({ items: [] });
  vi.mocked(api.spellcheck).mockReset().mockResolvedValue({ available: false, language: 'fr', matches: [] });
  vi.mocked(createCollabProvider).mockClear();
  localStorage.clear();
});

describe('DocPage — rôle effectif (bug d\'accès 2026-12-24)', () => {
  it('membre « write » (pas le ownerId) : l\'éditeur est ÉDITABLE', async () => {
    vi.mocked(api.getDocument).mockResolvedValue(foreignDoc('write'));
    const { container } = renderDoc();

    // Le document est chargé (le bouton Partager ne rend que si `doc.projectId`).
    await waitFor(() => expect(screen.getByTestId('share-project')).toBeTruthy());
    await waitFor(() => expect(container.querySelector('.nb-editor-host .cm-content')).toBeTruthy());
    const content = container.querySelector('.nb-editor-host .cm-content')!;
    expect(content.getAttribute('contenteditable')).toBe('true');
    // Aucun bandeau « Lecture seule ».
    expect(screen.queryByText(/Lecture seule/)).toBeNull();
  });

  it('membre « read » : l\'éditeur est en lecture seule + bandeau', async () => {
    vi.mocked(api.getDocument).mockResolvedValue(foreignDoc('read'));
    const { container } = renderDoc();

    await waitFor(() => expect(container.querySelector('.nb-editor-host .cm-content')).toBeTruthy());
    const content = container.querySelector('.nb-editor-host .cm-content')!;
    expect(content.getAttribute('contenteditable')).not.toBe('true');
    expect(screen.getByText(/Lecture seule/)).toBeTruthy();
  });

  it('propriétaire du document (myRole owner) : éditable', async () => {
    vi.mocked(api.getDocument).mockResolvedValue({
      ...foreignDoc('owner'),
      ownerId: USER.id,
    });
    const { container } = renderDoc();

    await waitFor(() => expect(container.querySelector('.nb-editor-host .cm-content')).toBeTruthy());
    const content = container.querySelector('.nb-editor-host .cm-content')!;
    expect(content.getAttribute('contenteditable')).toBe('true');
  });
});

describe('DocPage — drawer « Partager » (exigence 2026-12-24)', () => {
  it('clic sur « Partager » : le volet s\'ouvre (aucune navigation de page)', async () => {
    vi.mocked(api.getDocument).mockResolvedValue(foreignDoc('write'));
    renderDoc();

    await waitFor(() => expect(screen.getByTestId('share-project')).toBeTruthy());
    fireEvent.click(screen.getByTestId('share-project'));

    // Le drawer est monté ; SharePanel a chargé le projet.
    expect(screen.getByTestId('share-panel')).toBeTruthy();
    await waitFor(() => expect(api.getProject).toHaveBeenCalledWith(PROJECT_ID));
    expect(screen.getByTestId('share-panel-title').textContent).toContain('Partages');

    // Fermeture par le bouton « Fermer ».
    fireEvent.click(screen.getByRole('button', { name: /Fermer/ }));
    await waitFor(() => expect(screen.queryByTestId('share-panel')).toBeNull());
  });
});

describe('DocPage — PDF automatique au passage fidèle (exigence 2026-12-24)', () => {
  it('cliquer « Aperçu fidèle » lance le rendu PDF sans cliquer sur « Relancer »', async () => {
    vi.mocked(api.getDocument).mockResolvedValue(foreignDoc('write'));
    renderDoc();

    // Rendu rapide démarré (format html) — précondition.
    await waitFor(() =>
      expect(api.startRender).toHaveBeenCalledWith(
        DOC_ID,
        expect.objectContaining({ format: 'html' }),
        expect.anything(),
      ),
    );

    // Passage sur l'onglet fidèle : le PDF doit se charger TOUT SEUL.
    fireEvent.click(screen.getByRole('button', { name: 'Aperçu fidèle' }));
    await waitFor(() =>
      expect(api.startRender).toHaveBeenCalledWith(
        DOC_ID,
        expect.objectContaining({ format: 'pdf' }),
        expect.anything(),
      ),
    );
  });

  it('une venue sur l\'onglet fidèle = UN seul rendu automatique (pas de boucle)', async () => {
    vi.mocked(api.getDocument).mockResolvedValue(foreignDoc('write'));
    renderDoc();

    await waitFor(() =>
      expect(api.startRender).toHaveBeenCalledWith(
        DOC_ID,
        expect.objectContaining({ format: 'html' }),
        expect.anything(),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Aperçu fidèle' }));
    await waitFor(() =>
      expect(api.startRender).toHaveBeenCalledWith(
        DOC_ID,
        expect.objectContaining({ format: 'pdf' }),
        expect.anything(),
      ),
    );
    const pdfCalls = vi.mocked(api.startRender).mock.calls.filter(
      (call) => (call[1] as { format: string }).format === 'pdf',
    );
    expect(pdfCalls).toHaveLength(1);
  });
});