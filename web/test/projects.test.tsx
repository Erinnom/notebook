/**
 * Tests « Mes Projets » (/dashboard) et redirection projet (/projects/:id) —
 * couche projets (décisions D16 + D17) : listing (nom, compte de documents,
 * date), création, renommage en ligne, suppression (avec confirmation — les
 * documents sont conservés côté server), et REDIRECTION directe vers un
 * éditeur : `/projects/:id` → `/doc/<dernier>` (projet vide → création
 * « Sans titre » dans le projet).
 *
 * API mockée, MemoryRouter — même pattern que tree-sidebar.test.tsx.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api', () => ({
  api: {
    listProjects: vi.fn(),
    createProject: vi.fn(),
    renameProject: vi.fn(),
    deleteProject: vi.fn(),
    listSharedProjects: vi.fn(),
    leaveProject: vi.fn(),
    listDocuments: vi.fn(),
    createDocument: vi.fn(),
    deleteDocument: vi.fn(),
  },
}));

import { api } from '../src/api';
import { ApiError } from '../src/api/client';
import { ProjectRedirectPage } from '../src/pages/ProjectRedirect';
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
        <Route path="/projects/:id" element={<ProjectRedirectPage />} />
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
  // Défaut : aucun projet partagé (« Partagés avec moi » vide, D26).
  vi.mocked(api.listSharedProjects).mockReset().mockResolvedValue({ items: [] });
  vi.mocked(api.leaveProject).mockReset();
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

  it('liste vide : état vide conçu — titre, phrase, action primaire', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({ items: [] });
    renderProjects();

    await waitFor(() => expect(screen.getByTestId('projects-empty')).toBeTruthy());
    const empty = screen.getByTestId('projects-empty');
    expect(within(empty).getByRole('heading', { name: 'Aucun projet pour l\'instant' })).toBeTruthy();
    expect(within(empty).getByRole('button', { name: 'Nouveau projet' })).toBeTruthy();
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
    // Retour positif de l'action (toast de succès).
    await waitFor(() => expect(screen.getByText('Projet « Alpha » créé.')).toBeTruthy());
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

  it('suppression : confirmation puis DELETE (cascade côté server)', async () => {
    stubConfirm(true);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT, OTHER_PROJECT] });
    vi.mocked(api.deleteProject).mockResolvedValue(undefined);
    renderProjects();

    // Projet porteur d'un document : la confirmation annonce la suppression.
    await waitFor(() => expect(screen.getByTestId(`project-delete-${OTHER_PROJECT_ID}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`project-delete-${OTHER_PROJECT_ID}`));

    await waitFor(() => expect(api.deleteProject).toHaveBeenCalledWith(OTHER_PROJECT_ID));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('supprimés définitivement'));
    // Retour positif de l'action (toast de succès).
    await waitFor(() => expect(screen.getByText('Projet supprimé.')).toBeTruthy());
  });

  it('suppression : confirmation refusée → aucun appel', async () => {
    stubConfirm(false);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT] });
    renderProjects();

    await waitFor(() => expect(screen.getByText('Mes documents')).toBeTruthy());
    fireEvent.click(screen.getByTestId(`project-delete-${PROJECT_ID}`));

    expect(api.deleteProject).not.toHaveBeenCalled();
  });

  /* ------------------------------------------- Partagés avec moi (D26) */

  const SHARED = {
    id: OTHER_PROJECT_ID,
    name: 'Projet de Bob',
    ownerPseudo: 'Bob',
    role: 'write' as const,
    documentCount: 2,
    updatedAt: '2026-12-20T09:00:00.000Z',
  };

  it('« Partagés avec moi » : section avec propriétaire, rôle et bouton Quitter', async () => {
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT] });
    vi.mocked(api.listSharedProjects).mockResolvedValue({ items: [SHARED] });
    renderProjects();

    await waitFor(() => expect(screen.getByTestId('shared-project-list')).toBeTruthy());
    expect(screen.getByText('Partagés avec moi')).toBeTruthy();
    expect(screen.getByTestId(`shared-name-${OTHER_PROJECT_ID}`)).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
    // Rôle traduit : write → « Lecture + écriture ».
    expect(screen.getByTestId(`shared-role-${OTHER_PROJECT_ID}`).textContent).toBe('Lecture + écriture');
    // Pas de bouton Renommer/Supprimer sur les projets reçus.
    expect(screen.queryByTestId(`project-rename-${OTHER_PROJECT_ID}`)).toBeNull();
    expect(screen.queryByTestId(`project-delete-${OTHER_PROJECT_ID}`)).toBeNull();
  });

  it('quitter un projet partagé : confirmation puis DELETE …/members/me', async () => {
    stubConfirm(true);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT] });
    vi.mocked(api.listSharedProjects)
      .mockResolvedValueOnce({ items: [SHARED] })
      .mockResolvedValue({ items: [] });
    vi.mocked(api.leaveProject).mockResolvedValue(undefined);
    renderProjects();

    await waitFor(() => expect(screen.getByTestId(`shared-leave-${OTHER_PROJECT_ID}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`shared-leave-${OTHER_PROJECT_ID}`));

    await waitFor(() => expect(api.leaveProject).toHaveBeenCalledWith(OTHER_PROJECT_ID));
    await waitFor(() => expect(screen.queryByTestId('shared-project-list')).toBeNull());
  });

  it('quitter : confirmation refusée → aucun appel', async () => {
    stubConfirm(false);
    vi.mocked(api.listProjects).mockResolvedValue({ items: [PROJECT] });
    vi.mocked(api.listSharedProjects).mockResolvedValue({ items: [SHARED] });
    renderProjects();

    await waitFor(() => expect(screen.getByTestId(`shared-leave-${OTHER_PROJECT_ID}`)).toBeTruthy());
    fireEvent.click(screen.getByTestId(`shared-leave-${OTHER_PROJECT_ID}`));

    expect(api.leaveProject).not.toHaveBeenCalled();
  });
});

describe('ProjectRedirectPage (/projects/:id → éditeur direct, D17)', () => {
  it('projet non vide : redirection vers /doc/<dernier> (tri server)', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue({ items: [DOC] });
    renderProject(`/projects/${OTHER_PROJECT_ID}`);

    // Listing filtré par le projet, limite 1 (le plus récemment modifié).
    await waitFor(() =>
      expect(api.listDocuments).toHaveBeenCalledWith(
        { projectId: OTHER_PROJECT_ID, limit: 1 },
        expect.anything(),
      ),
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe(`/doc/${DOC.id}`));
    // Aucune création : le projet a déjà un document.
    expect(api.createDocument).not.toHaveBeenCalled();
  });

  it('projet vide : création « Sans titre » DANS le projet puis ouverture', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue({ items: [] });
    vi.mocked(api.createDocument).mockResolvedValue({
      id: 'doc-neuf',
      title: 'Sans titre',
      updatedAt: '2026-12-16T12:00:00.000Z',
    });
    renderProject(`/projects/${OTHER_PROJECT_ID}`);

    await waitFor(() =>
      expect(api.createDocument).toHaveBeenCalledWith(
        { title: 'Sans titre', projectId: OTHER_PROJECT_ID },
        expect.anything(),
      ),
    );
    await waitFor(() => expect(screen.getByTestId('probe').textContent).toBe('/doc/doc-neuf'));
  });

  it('projet introuvable (ou d\'autrui) : message + retour à mes projets', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue({ items: [] });
    vi.mocked(api.createDocument).mockRejectedValue(
      new ApiError(404, 'not_found', 'Projet introuvable'),
    );
    renderProject('/projects/inexistant');

    await waitFor(() => expect(screen.getByTestId('project-redirect-error')).toBeTruthy());
    expect(screen.getByText('Projet introuvable')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Retour à mes projets' }).getAttribute('href')).toBe('/dashboard');
  });
});