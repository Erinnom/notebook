/**
 * Tests « Mes Projets » (/dashboard) et vue projet (/projects/:id) — couche
 * projets (décision D16) : listing (nom, compte de documents, date),
 * création, renommage en ligne, suppression (avec confirmation — les
 * documents sont conservés côté server), liste des documents DU PROJET et
 * création « Nouveau document » DANS le projet (projectId explicite).
 *
 * API mockée, MemoryRouter — même pattern que tree-sidebar.test.tsx.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    listProjects: vi.fn(),
    createProject: vi.fn(),
    renameProject: vi.fn(),
    deleteProject: vi.fn(),
    listDocuments: vi.fn(),
    createDocument: vi.fn(),
    deleteDocument: vi.fn(),
  },
}));

import { api } from '../src/api';
import { ProjectPage } from '../src/pages/ProjectPage';
import { ProjectsPage } from '../src/pages/ProjectsPage';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const PROJECT = { id: PROJECT_ID, name: 'Mes documents', documentCount: 0, updatedAt: '2026-12-16T10:00:00.000Z' };
const OTHER_PROJECT = {
  id: OTHER_PROJECT_ID,
  name: 'Alpha',
  documentCount: 1,
  updatedAt: '2026-12-16T11:00:00.000Z',
};
const DOC = { id: '33333333-3333-4333-8333-333333333333', title: 'Rapport alpha', updatedAt: '2026-12-16T10:30:00.000Z' };

/** Sonde de navigation : expose le pathname courant. */
function LocationProbe() {
  const location = useLocation();
  return <span data-testid="probe">{location.pathname}</span>;
}

function renderProjects() {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route path="/dashboard" element={<ProjectsPage />} />
        <Route path="/projects/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderProject(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects/:id" element={<ProjectPage />} />
        <Route path="/doc/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Stub de window.confirm (jsdom) — retour programmable. */
function stubConfirm(result: boolean): void {
  window.confirm = vi.fn(() => result);
}

beforeEach(() => {
  vi.mocked(api.listProjects).mockReset();
  vi.mocked(api.createProject).mockReset();
  vi.mocked(api.renameProject).mockReset();
  vi.mocked(api.deleteProject).mockReset();
  vi.mocked(api.listDocuments).mockReset();
  vi.mocked(api.createDocument).mockReset();
  vi.mocked(api.deleteDocument).mockReset();
});

describe('ProjectsPage (« Mes Projets »)', () => {
  it('affiche les projets (nom, compte de documents) et le titre de la page', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({ items: [OTHER_PROJECT, PROJECT] });
    renderProjects();

    expect(screen.getByRole('heading', { name: 'Mes Projets' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('project-list')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(screen.getByText('Mes documents')).toBeTruthy();
    // Compte de documents affiché (singulier français : « 1 document », « 0 document »).
    expect(screen.getByText(/1 document ·/)).toBeTruthy();
    expect(screen.getByText(/0 document ·/)).toBeTruthy();
  });

  it('création : formulaire en ligne → POST /api/projects puis rechargement', async () => {
    vi.mocked(api.listProjects)
      .mockResolvedValueOnce({ items: [PROJECT] })
      .mockResolvedValue({ items: [PROJECT, OTHER_PROJECT] });
    vi.mocked(api.createProject).mockResolvedValue({ ...OTHER_PROJECT, createdAt: undefined });
    renderProjects();

    await waitFor(() => expect(screen.getByTestId('project-list')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Nouveau projet' }));
    fireEvent.change(screen.getByTestId('new-project-name'), { target: { value: 'Alpha' } });
    fireEvent.click(screen.getByTestId('project-create-submit'));

    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith({ name: 'Alpha' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
  });

  it('renommage en ligne : PATCH puis rechargement', async () => {
    vi.mocked(api.listProjects)
      .mockResolvedValueOnce({ items: [PROJECT] })
      .mockResolvedValue({ items: [{ ...PROJECT, name: 'Mes docs' }] });
    vi.mocked(api.renameProject).mockResolvedValue({ ...PROJECT, name: 'Mes docs' });
    renderProjects();

    await waitFor(() => expect(screen.getByText('Mes documents')).toBeTruthy());
    fireEvent.click(screen.getByTestId(`project-rename-${PROJECT_ID}`));
    const input = screen.getByTestId(`project-rename-input-${PROJECT_ID}`) as HTMLInputElement;
    expect(input.value).toBe('Mes documents');
    fireEvent.change(input, { target: { value: 'Mes docs' } });
    fireEvent.blur(input);

    await waitFor(() => expect(api.renameProject).toHaveBeenCalledWith(PROJECT_ID, 'Mes docs'));
    await waitFor(() => expect(screen.getByText('Mes docs')).toBeTruthy());
  });

  it('suppression : confirmation puis DELETE (documents conservés côté server)', async () => {
    stubConfirm(true);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT, OTHER_PROJECT] });
    vi.mocked(api.deleteProject).mockResolvedValue(undefined);
    renderProjects();

    // Projet porteur d'un document : la confirmation mentionne la conservation.
    await waitFor(() => expect(screen.getByTestId(`project-delete-${OTHER_PROJECT_ID}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`project-delete-${OTHER_PROJECT_ID}`));

    await waitFor(() => expect(api.deleteProject).toHaveBeenCalledWith(OTHER_PROJECT_ID));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('conservés'));
  });

  it('suppression : confirmation refusée → aucun appel', async () => {
    stubConfirm(false);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT] });
    renderProjects();

    await waitFor(() => expect(screen.getByText('Mes documents')).toBeTruthy());
    fireEvent.click(screen.getByTestId(`project-delete-${PROJECT_ID}`));

    expect(api.deleteProject).not.toHaveBeenCalled();
  });
});

describe('ProjectPage (vue projet)', () => {
  it('liste les documents DU PROJET (filtre projectId) et crée dans ce projet', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({ items: [OTHER_PROJECT] });
    vi.mocked(api.listDocuments).mockResolvedValue({ items: [DOC] });
    vi.mocked(api.createDocument).mockResolvedValue({ id: 'doc-neuf', title: 'Sans titre', updatedAt: '2026-12-16T12:00:00.000Z' });
    renderProject(`/projects/${OTHER_PROJECT_ID}`);

    await waitFor(() => expect(screen.getByTestId('project-title').textContent).toBe('Alpha'));
    // Le listing est filtré par le projet (aucun écrasement inter-projets).
    await waitFor(() =>
      expect(api.listDocuments).toHaveBeenCalledWith({ projectId: OTHER_PROJECT_ID, limit: 100 }),
    );
    await waitFor(() => expect(screen.getByText('Rapport alpha')).toBeTruthy());

    // « Nouveau document » : création DANS ce projet puis navigation.
    fireEvent.click(screen.getByRole('button', { name: 'Nouveau document' }));
    await waitFor(() =>
      expect(api.createDocument).toHaveBeenCalledWith({ title: 'Sans titre', projectId: OTHER_PROJECT_ID }),
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('/doc/doc-neuf'));
  });

  it('corbeille : confirmation puis DELETE du document', async () => {
    stubConfirm(true);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [OTHER_PROJECT] });
    vi.mocked(api.listDocuments).mockResolvedValue({ items: [DOC] });
    vi.mocked(api.deleteDocument).mockResolvedValue(undefined);
    renderProject(`/projects/${OTHER_PROJECT_ID}`);

    await waitFor(() => expect(screen.getByText('Rapport alpha')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Corbeille' }));

    await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledWith(DOC.id));
  });

  it('projet introuvable (ou d\'autrui) : message + retour à mes projets', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT] });
    renderProject('/projects/inexistant');

    await waitFor(() => expect(screen.getByText('Projet introuvable.')).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Retour à mes projets' }).getAttribute('href')).toBe('/dashboard');
  });
});