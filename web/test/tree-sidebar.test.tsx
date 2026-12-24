/**
 * Tests de l'arborescence latérale (« Projet » → documents → images) :
 * TreeSidebar (listing, navigation, surlignage du document courant, clic
 * image = insertion ou copie selon les droits, bouton « copier » par ligne,
 * rafraîchissement après upload), garde invité et liste des documents FOURNIE
 * par la résolution du partage (décision D17 : l'invité voit tous les
 * documents du projet).
 *
 * API mockée, MemoryRouter pour la navigation, éditeur CodeMirror réel pour
 * la garde invité (même pattern que guest.test.tsx).
 */

import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    listDocuments: vi.fn(),
    listDocumentAssets: vi.fn(),
    fetchAssetImage: vi.fn(),
    resolveShare: vi.fn(),
    guestStartRender: vi.fn(),
    guestRenderStatus: vi.fn(),
    updateDocument: vi.fn(),
    deleteDocument: vi.fn(),
    renameAsset: vi.fn(),
    deleteAsset: vi.fn(),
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
import {
  assetMarkdown,
  formatBytes,
  initialTreeOpen,
  TREE_OPEN_STORAGE_KEY,
  TREE_POLL_MS,
  TreeSidebar,
  useTreeOpen,
  type TreeSidebarProps,
} from '../src/components/TreeSidebar';
import { GuestPage } from '../src/pages/GuestPage';

const DOC_CURRENT = { id: '11111111-1111-4111-8111-111111111111', title: 'Doc courant', updatedAt: '2026-12-16T10:00:00.000Z' };
const DOC_OTHER = { id: '22222222-2222-4222-8222-222222222222', title: 'Doc autre', updatedAt: '2026-12-15T10:00:00.000Z' };
/** Document créé par un AUTRE membre pendant que l'onglet est ouvert
 *  (bug 2026-12-24 — actualisation périodique de l'arborescence). */
const DOC_REMOTE = { id: '55555555-5555-4555-8555-555555555555', title: 'Doc créé par un autre', updatedAt: '2026-12-24T10:00:00.000Z' };
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const ASSET = {
  id: '33333333-3333-4333-8333-333333333333',
  filename: 'photo.png',
  mime: 'image/png',
  byteSize: 204800,
  createdAt: '2026-12-16T09:00:00.000Z',
};
const ASSET_MARKDOWN = `![photo](asset:${ASSET.id})`;

function renderGuest(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/s/:token" element={<GuestPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Sonde de navigation : expose le pathname courant (test du clic document). */
function LocationProbe() {
  const location = useLocation();
  return <span data-testid="probe">{location.pathname}</span>;
}

function sidebarElement(
  props: Omit<TreeSidebarProps, 'documentId'> & { documentId?: string },
  refreshToken?: number,
) {
  const documentId = props.documentId ?? DOC_CURRENT.id;
  return (
    <MemoryRouter initialEntries={[`/doc/${documentId}`]}>
      <Routes>
        <Route
          path="/doc/:id"
          element={
            <>
              <TreeSidebar documentId={documentId} {...props} refreshToken={refreshToken} />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

function renderSidebar(
  props: Omit<TreeSidebarProps, 'documentId'> & { documentId?: string },
  refreshToken?: number,
) {
  return render(sidebarElement(props, refreshToken));
}

/** Bouton d'une ligne image (vignette + nom + mémo) — premier des deux
 *  boutons de la ligne (le second est « copier »). */
function assetRowButton(assetId: string): HTMLButtonElement {
  const row = screen.getByTestId(`tree-asset-${assetId}`);
  return within(row).getAllByRole('button')[0] as HTMLButtonElement;
}

beforeEach(() => {
  vi.mocked(api.listDocuments).mockReset();
  vi.mocked(api.listDocumentAssets).mockReset();
  vi.mocked(api.fetchAssetImage).mockReset();
  vi.mocked(api.resolveShare).mockReset();
  vi.mocked(api.guestStartRender).mockReset();
  vi.mocked(api.guestRenderStatus).mockReset();
  vi.mocked(api.updateDocument).mockReset();
  vi.mocked(api.deleteDocument).mockReset();
  vi.mocked(api.renameAsset).mockReset();
  vi.mocked(api.deleteAsset).mockReset();
  localStorage.clear();

  vi.mocked(api.listDocuments).mockResolvedValue({ items: [DOC_CURRENT, DOC_OTHER] });
  vi.mocked(api.listDocumentAssets).mockResolvedValue([ASSET]);
  vi.mocked(api.fetchAssetImage).mockResolvedValue(
    new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
  );
  vi.mocked(api.guestStartRender).mockResolvedValue({ jobId: 'g-job', status: 'queued', reused: false });
  vi.mocked(api.guestRenderStatus).mockResolvedValue({ jobId: 'g-job', status: 'running' });

  // Presse-papiers : jsdom ne fournit pas navigator.clipboard.
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
    writable: true,
  });
});

describe('helpers', () => {
  it('formatBytes : o / Ko / Mo', () => {
    expect(formatBytes(512)).toBe('512 o');
    expect(formatBytes(204800)).toBe('200 Ko');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 Mo');
  });

  it('assetMarkdown : ![nom](asset:<id>) (nom sans extension)', () => {
    expect(assetMarkdown(ASSET)).toBe(ASSET_MARKDOWN);
    expect(assetMarkdown({ ...ASSET, filename: 'sans-extension' })).toBe(
      `![sans-extension](asset:${ASSET.id})`,
    );
  });

  it('initialTreeOpen : mémorisé prime ; sinon ouvert si viewport ≥ 1280px', () => {
    // Stub jsdom (setup.ts) : matchMedia.matches = false → viewport étroit.
    localStorage.clear();
    expect(initialTreeOpen()).toBe(false);

    const original = window.matchMedia;
    const wideMatchMedia = ((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      window.matchMedia = wideMatchMedia;
      expect(initialTreeOpen()).toBe(true); // défaut OUVERT en viewport large.
    } finally {
      window.matchMedia = original;
    }

    localStorage.setItem(TREE_OPEN_STORAGE_KEY, 'closed');
    expect(initialTreeOpen()).toBe(false); // mémorisé prime sur la largeur.
    localStorage.setItem(TREE_OPEN_STORAGE_KEY, 'open');
    expect(initialTreeOpen()).toBe(true);
  });

  it('useTreeOpen : la bascule inverse l\'état et le mémorise', () => {
    localStorage.clear();
    const { result } = renderHook(() => useTreeOpen());
    expect(result.current[0]).toBe(false); // viewport étroit (stub) → fermé.
    act(() => result.current[1]());
    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem(TREE_OPEN_STORAGE_KEY)).toBe('open');
    act(() => result.current[1]());
    expect(result.current[0]).toBe(false);
    expect(localStorage.getItem(TREE_OPEN_STORAGE_KEY)).toBe('closed');
  });
});

describe('TreeSidebar — utilisateur authentifié', () => {
  it('liste les documents, surligne le courant, navigue au clic', async () => {
    const onInsert = vi.fn();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert });

    await waitFor(() => expect(screen.getByTestId(`tree-doc-${DOC_OTHER.id}`)).toBeTruthy());
    expect(screen.getByText('Doc courant')).toBeTruthy();
    expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`).getAttribute('aria-current')).toBe('page');

    fireEvent.click(screen.getByTestId(`tree-doc-${DOC_OTHER.id}`));
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(`/doc/${DOC_OTHER.id}`));
    expect(api.listDocuments).toHaveBeenCalled();
  });

  it('projectId : le listing des documents est FILTRÉ par le projet ouvert (D16)', async () => {
    renderSidebar({
      showDocuments: true,
      canInsert: true,
      onInsert: vi.fn(),
      projectId: PROJECT_ID,
    });
    await waitFor(() =>
      expect(api.listDocuments).toHaveBeenCalledWith({ projectId: PROJECT_ID }, expect.anything()),
    );
  });

  it('projectId null (document hérité non rattaché) : listing sans filtre', async () => {
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn(), projectId: null });
    await waitFor(() => expect(api.listDocuments).toHaveBeenCalledWith({}, expect.anything()));
  });

  it('liste les images (vignette, nom, mémo) ; clic = insertion au curseur', async () => {
    const onInsert = vi.fn();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert });

    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());
    expect(screen.getByText('photo.png')).toBeTruthy();
    expect(screen.getByText('PNG · 200 Ko')).toBeTruthy();
    expect(api.fetchAssetImage).toHaveBeenCalledWith(ASSET.id, expect.objectContaining({}));

    fireEvent.click(assetRowButton(ASSET.id));
    expect(onInsert).toHaveBeenCalledWith(ASSET_MARKDOWN);
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('lecture seule : clic image = copie du markdown, aucune insertion', async () => {
    const onInsert = vi.fn();
    renderSidebar({ showDocuments: true, canInsert: false, onInsert });

    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());
    fireEvent.click(assetRowButton(ASSET.id));
    expect(onInsert).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(ASSET_MARKDOWN),
    );
  });

  it('bouton « copier » par ligne : copie le markdown sans insérer', async () => {
    const onInsert = vi.fn();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert });

    await waitFor(() => expect(screen.getByTestId(`tree-copy-${ASSET.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`tree-copy-${ASSET.id}`));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(ASSET_MARKDOWN),
    );
    expect(onInsert).not.toHaveBeenCalled();
  });

  it('écriture : renommage en ligne d\'image (PATCH, nom d\'affichage seul)', async () => {
    const updated = { ...ASSET, filename: 'renommee.png' };
    vi.mocked(api.renameAsset).mockResolvedValue(updated);
    const onNotify = vi.fn();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn(), onNotify });

    await waitFor(() =>
      expect(screen.getByTestId(`tree-rename-asset-${ASSET.id}`)).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId(`tree-rename-asset-${ASSET.id}`));
    const input = screen.getByTestId('tree-asset-rename-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'renommee.png' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(api.renameAsset).toHaveBeenCalledWith(DOC_CURRENT.id, ASSET.id, 'renommee.png', {}),
    );
    await waitFor(() => expect(screen.getByText('renommee.png')).toBeTruthy());
    expect(onNotify).toHaveBeenCalledWith('Image renommée.', 'success');
  });

  it('écriture : suppression d\'image (confirmation puis DELETE, ligne retirée)', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.deleteAsset).mockResolvedValue(undefined);
    const onNotify = vi.fn();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn(), onNotify });

    await waitFor(() =>
      expect(screen.getByTestId(`tree-delete-asset-${ASSET.id}`)).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId(`tree-delete-asset-${ASSET.id}`));

    await waitFor(() =>
      expect(api.deleteAsset).toHaveBeenCalledWith(DOC_CURRENT.id, ASSET.id, {}),
    );
    await waitFor(() => expect(screen.getByTestId('tree-assets-empty')).toBeTruthy());
    expect(onNotify).toHaveBeenCalledWith('Image supprimée.', 'success');
    confirm.mockRestore();
  });

  it('suppression d\'image : confirmation refusée → aucun DELETE', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });

    await waitFor(() =>
      expect(screen.getByTestId(`tree-delete-asset-${ASSET.id}`)).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId(`tree-delete-asset-${ASSET.id}`));
    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());
    expect(api.deleteAsset).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('lecture seule : aucune action renommage/suppression sur les images', async () => {
    renderSidebar({ showDocuments: true, canInsert: false, onInsert: vi.fn() });

    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());
    expect(screen.queryByTestId(`tree-rename-asset-${ASSET.id}`)).toBeNull();
    expect(screen.queryByTestId(`tree-delete-asset-${ASSET.id}`)).toBeNull();
    // Le bouton « copier » reste disponible en lecture seule.
    expect(screen.getByTestId(`tree-copy-${ASSET.id}`)).toBeTruthy();
  });

  it('section Images vide → message explicite', async () => {
    vi.mocked(api.listDocumentAssets).mockResolvedValue([]);
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });
    await waitFor(() => expect(screen.getByTestId('tree-assets-empty')).toBeTruthy());
    expect(screen.getByTestId('tree-assets-empty').textContent).toBe('Aucune image');
  });

  it('refreshToken : re-fetch du listing après téléversement', async () => {
    const view = renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });
    await waitFor(() => expect(api.listDocumentAssets).toHaveBeenCalledTimes(1));
    view.rerender(sidebarElement({ showDocuments: true, canInsert: true, onInsert: vi.fn() }, 1));
    await waitFor(() => expect(api.listDocumentAssets).toHaveBeenCalledTimes(2));
  });

  it('navigation /doc/a → /doc/b : la liste des documents est re-fetchée (nouveau document visible)', async () => {
    // Régression (brief 2026-12-17) : la création d'un document depuis la
    // page réutilise le composant — sans `documentId` en dépendances du
    // listing, le nouveau document n'apparaissait jamais dans l'arborescence.
    const props = { showDocuments: true, canInsert: true, onInsert: vi.fn() };
    const view = renderSidebar({ ...props, documentId: DOC_CURRENT.id });
    await waitFor(() => expect(api.listDocuments).toHaveBeenCalledTimes(1));
    view.rerender(sidebarElement({ ...props, documentId: DOC_OTHER.id }));
    await waitFor(() => expect(api.listDocuments).toHaveBeenCalledTimes(2));
  });

  it('canRename : renommage en ligne (✎ → champ → Entrée) + callback onRenamed', async () => {
    vi.mocked(api.updateDocument).mockResolvedValue({ ...DOC_CURRENT, title: 'Nouveau titre' });
    const onRenamed = vi.fn();
    renderSidebar({
      showDocuments: true,
      canInsert: true,
      onInsert: vi.fn(),
      canRename: true,
      onRenamed,
    });

    await waitFor(() => expect(screen.getByTestId(`tree-rename-${DOC_CURRENT.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`tree-rename-${DOC_CURRENT.id}`));
    const input = screen.getByTestId('tree-rename-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Nouveau titre' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(api.updateDocument).toHaveBeenCalledWith(DOC_CURRENT.id, { title: 'Nouveau titre' }),
    );
    await waitFor(() =>
      expect(onRenamed).toHaveBeenCalledWith(expect.objectContaining({ title: 'Nouveau titre' })),
    );
    expect(screen.getByText('Nouveau titre')).toBeTruthy();
  });

  it('canRename absent (invité, lecture) : aucun bouton de renommage', async () => {
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });
    await waitFor(() => expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeTruthy());
    expect(screen.queryByTestId(`tree-rename-${DOC_CURRENT.id}`)).toBeNull();
  });

  it('renommage échoué : le titre précédent est conservé, pas de callback', async () => {
    vi.mocked(api.updateDocument).mockRejectedValue(new Error('429'));
    const onRenamed = vi.fn();
    renderSidebar({
      showDocuments: true,
      canInsert: true,
      onInsert: vi.fn(),
      canRename: true,
      onRenamed,
    });
    await waitFor(() => expect(screen.getByTestId(`tree-rename-${DOC_CURRENT.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`tree-rename-${DOC_CURRENT.id}`));
    const input = screen.getByTestId('tree-rename-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Cassé' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.updateDocument).toHaveBeenCalled());
    expect(onRenamed).not.toHaveBeenCalled();
    expect(screen.getByText('Doc courant')).toBeTruthy();
  });

  /* Suppression DEPUIS L'ARBORESCENCE (brief utilisateur 2026-12-20 :
     « plutôt que depuis l'en-tête de l'éditeur ») — propriétaire seulement. */
  it('canDeleteDocuments : suppression (✕ → confirmation → DELETE, ligne retirée, callback)', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.deleteDocument).mockResolvedValue(undefined);
    const onDocumentDeleted = vi.fn();
    renderSidebar({
      showDocuments: true,
      canInsert: true,
      onInsert: vi.fn(),
      canDeleteDocuments: true,
      onDocumentDeleted,
    });

    await waitFor(() => expect(screen.getByTestId(`tree-delete-${DOC_CURRENT.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`tree-delete-${DOC_CURRENT.id}`));
    expect(confirm).toHaveBeenCalledWith('Mettre « Doc courant » à la corbeille ?');

    await waitFor(() =>
      expect(api.deleteDocument).toHaveBeenCalledWith(DOC_CURRENT.id),
    );
    await waitFor(() =>
      expect(onDocumentDeleted).toHaveBeenCalledWith(DOC_CURRENT.id),
    );
    // La ligne disparaît de l'arborescence ; l'autre document reste.
    await waitFor(() => expect(screen.queryByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeNull());
    expect(screen.getByTestId(`tree-doc-${DOC_OTHER.id}`)).toBeTruthy();
    confirm.mockRestore();
  });

  it('suppression : confirmation refusée → aucun DELETE, pas de callback', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onDocumentDeleted = vi.fn();
    renderSidebar({
      showDocuments: true,
      canInsert: true,
      onInsert: vi.fn(),
      canDeleteDocuments: true,
      onDocumentDeleted,
    });

    await waitFor(() => expect(screen.getByTestId(`tree-delete-${DOC_CURRENT.id}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`tree-delete-${DOC_CURRENT.id}`));
    await waitFor(() => expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeTruthy());
    expect(api.deleteDocument).not.toHaveBeenCalled();
    expect(onDocumentDeleted).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('canDeleteDocuments absent (invité, lecture) : aucun bouton de suppression', async () => {
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });
    await waitFor(() => expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeTruthy());
    expect(screen.queryByTestId(`tree-delete-${DOC_CURRENT.id}`)).toBeNull();
  });
});

describe('TreeSidebar — actualisation périodique (bug 2026-12-24)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('un document créé par un AUTRE membre apparaît au re-polling', async () => {
    vi.useFakeTimers();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });
    // Chargement initial (flush des microtasks sous faux timers).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.listDocuments).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeTruthy();

    // Un autre membre crée un document : le poll suivant rapporte la
    // liste mise à jour — sans navigation ni rechargement de page.
    vi.mocked(api.listDocuments).mockResolvedValue({ items: [DOC_REMOTE, DOC_CURRENT, DOC_OTHER] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TREE_POLL_MS);
    });

    expect(api.listDocuments).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId(`tree-doc-${DOC_REMOTE.id}`)).toBeTruthy();
  });

  it('une image téléversée par un autre membre apparaît au re-polling', async () => {
    vi.useFakeTimers();
    renderSidebar({ showDocuments: true, canInsert: true, onInsert: vi.fn() });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.listDocumentAssets).toHaveBeenCalledTimes(1);

    const remoteAsset = {
      id: '66666666-6666-4666-8666-666666666666',
      filename: 'capture.png',
      mime: 'image/png',
      byteSize: 1024,
      createdAt: '2026-12-24T11:00:00.000Z',
    };
    vi.mocked(api.listDocumentAssets).mockResolvedValue([ASSET, remoteAsset]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TREE_POLL_MS);
    });

    expect(api.listDocumentAssets).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId(`tree-asset-${remoteAsset.id}`)).toBeTruthy();
  });
});

describe('TreeSidebar — garde invité', () => {
  it('invité : aucune section Documents, section Images présente', async () => {
    renderSidebar({ showDocuments: false, canInsert: true, shareToken: 'tok-abc', onInsert: vi.fn() });
    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());
    expect(screen.queryByRole('heading', { name: 'Documents' })).toBeNull();
    expect(screen.getByRole('heading', { name: /^Images/ })).toBeTruthy();
    expect(api.listDocuments).not.toHaveBeenCalled();
    expect(api.listDocumentAssets).toHaveBeenCalledWith(
      DOC_CURRENT.id,
      expect.objectContaining({ shareToken: 'tok-abc' }),
    );
  });
});

describe('GuestPage — arborescence', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('invité lecture seule : panneau replié par défaut, bascule, Documents du projet + Images, clic = copie', async () => {
    vi.mocked(api.resolveShare).mockResolvedValue({
      projectId: PROJECT_ID,
      projectName: 'Projet partagé',
      role: 'read',
      documents: [DOC_CURRENT],
    });
    renderGuest('/s/tok-abc?pseudo=Alice');

    // Le bouton de bascule est présent ; panneau fermé (viewport étroit, stub).
    await waitFor(() => expect(screen.getByTestId('toggle-tree')).toBeTruthy());
    expect(screen.getByTestId('toggle-tree').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('tree-sidebar')).toBeNull();

    fireEvent.click(screen.getByTestId('toggle-tree'));
    expect(screen.getByTestId('tree-sidebar')).toBeTruthy();
    expect(screen.getByTestId('toggle-tree').getAttribute('aria-expanded')).toBe('true');

    // Listing des images AVEC le jeton de partage.
    await waitFor(() =>
      expect(api.listDocumentAssets).toHaveBeenCalledWith(
        DOC_CURRENT.id,
        expect.objectContaining({ shareToken: 'tok-abc' }),
      ),
    );
    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());

    // D17 : l'invité VOIT les documents du projet (liste fournie par la
    // résolution — aucun appel listDocuments, pas de session).
    expect(screen.getByRole('heading', { name: 'Documents' })).toBeTruthy();
    expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeTruthy();
    expect(api.listDocuments).not.toHaveBeenCalled();

    // Lecture seule : clic image = copie du markdown (pas d'insertion).
    fireEvent.click(assetRowButton(ASSET.id));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(ASSET_MARKDOWN),
    );
  });

  it('invité en écriture : clic image = insertion au curseur de l\'éditeur', async () => {
    vi.mocked(api.resolveShare).mockResolvedValue({
      projectId: PROJECT_ID,
      projectName: 'Projet écriture',
      role: 'write',
      documents: [DOC_CURRENT],
    });
    const { container } = renderGuest('/s/tok-xyz?pseudo=Bob');

    await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy());
    fireEvent.click(screen.getByTestId('toggle-tree'));
    await waitFor(() => expect(screen.getByTestId(`tree-asset-${ASSET.id}`)).toBeTruthy());

    fireEvent.click(assetRowButton(ASSET.id));
    await waitFor(() =>
      expect(container.querySelector('.cm-content')?.textContent).toContain(
        `![photo](asset:${ASSET.id})`,
      ),
    );
  });

  it('un document créé par un membre apparaît chez l\'invité au re-polling', async () => {
    vi.useFakeTimers();
    vi.mocked(api.resolveShare).mockResolvedValue({
      projectId: PROJECT_ID,
      projectName: 'Projet partagé',
      role: 'read',
      documents: [DOC_CURRENT],
    });
    renderGuest('/s/tok-poll?pseudo=Alice');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(api.resolveShare).toHaveBeenCalledTimes(1);

    // Un membre crée un document : la résolution suivante l'inclut —
    // l'invité le voit sans recharger le lien.
    vi.mocked(api.resolveShare).mockResolvedValue({
      projectId: PROJECT_ID,
      projectName: 'Projet partagé',
      role: 'read',
      documents: [DOC_REMOTE, DOC_CURRENT],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TREE_POLL_MS);
    });

    expect(api.resolveShare).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId('toggle-tree'));
    expect(screen.getByTestId(`tree-doc-${DOC_REMOTE.id}`)).toBeTruthy();
    // Le document OUVERT est conservé (pas de recréation du provider sur
    // un poll sans changement de document).
    expect(screen.getByTestId(`tree-doc-${DOC_CURRENT.id}`)).toBeTruthy();
  });
});