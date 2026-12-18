/**
 * « Mes Projets » (/dashboard) — page principale authentifiée (décision D16).
 *
 * Un projet est un conteneur de documents : cette page liste les projets de
 * l'utilisateur (nom, nombre de documents, date de modification — tri :
 * modification décroissante, côté server), et permet de créer, renommer et
 * supprimer des projets. Le clic sur un projet ouvre sa vue
 * (`/projects/:id`) ; la suppression d'un projet supprime son contenu en
 * cascade (documents, images, partages — décision utilisateur 2026-12-18,
 * openapi deleteProject).
 *
 * Le projet par défaut « Mes documents » est créé à la demande par le server
 * (premier GET /api/projects) : la liste n'est jamais vide pour un compte
 * authentifié.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import type { ProjectSummary } from '../api/types';
import { Button, ErrorNotice, Spinner } from '../components/ui';
import { useToasts, ToastStack } from '../components/Toast';

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  /** Identifiant du projet en cours de renommage (saisie en ligne). */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const { toasts, push, dismiss } = useToasts();

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const list = await api.listProjects();
      setProjects(list.items);
    } catch (loadError) {
      setError(errorMessage(loadError));
      setProjects([]);
    }
  }, []);

  // Chargement initial (le server crée le projet par défaut à la demande).
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (renamingId !== null) renameInputRef.current?.focus();
  }, [renamingId]);

  const handleCreate = async (): Promise<void> => {
    const name = newName.trim();
    if (name === '') return;
    setError(null);
    try {
      await api.createProject({ name });
      setNewName('');
      setCreating(false);
      await load();
    } catch (createError) {
      push(errorMessage(createError));
    }
  };

  const commitRename = async (id: string): Promise<void> => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (name === '') return;
    const previous = projects?.find((project) => project.id === id);
    if (previous && previous.name === name) return;
    setError(null);
    try {
      await api.renameProject(id, name);
      await load();
    } catch (renameError) {
      push(errorMessage(renameError));
    }
  };

  const handleDelete = async (project: ProjectSummary): Promise<void> => {
    const documents = project.documentCount;
    const message =
      documents === 0
        ? `Supprimer le projet « ${project.name} » ?`
        : `Supprimer le projet « ${project.name} » ? Ses ${documents} document(s) seront supprimés définitivement, avec leurs images et partages.`;
    if (!window.confirm(message)) return;
    setError(null);
    try {
      await api.deleteProject(project.id);
      await load();
    } catch (deleteError) {
      push(errorMessage(deleteError));
    }
  };

  return (
    <main className="nb-page">
      <div className="nb-row" style={{ marginBottom: '1rem' }}>
        <h1 style={{ margin: 0 }}>Mes Projets</h1>
        <span className="nb-spacer" style={{ flex: 1 }} />
        <Button variant="primary" onClick={() => setCreating(true)} disabled={creating || projects === null}>
          Nouveau projet
        </Button>
      </div>

      {creating ? (
        <div className="nb-row nb-project-create" style={{ marginBottom: '0.75rem' }}>
          <div className="nb-field" style={{ flex: 1, maxWidth: '420px' }}>
            <label htmlFor="new-project-name">Nom du projet</label>
            <input
              id="new-project-name"
              type="text"
              value={newName}
              maxLength={80}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleCreate();
                if (event.key === 'Escape') {
                  setCreating(false);
                  setNewName('');
                }
              }}
              data-testid="new-project-name"
            />
          </div>
          <Button variant="primary" onClick={() => void handleCreate()} data-testid="project-create-submit">
            Créer
          </Button>
          <Button
            onClick={() => {
              setCreating(false);
              setNewName('');
            }}
          >
            Annuler
          </Button>
        </div>
      ) : null}

      <ErrorNotice message={error} />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {projects === null ? <Spinner /> : null}

      {projects !== null && projects.length === 0 ? (
        <p className="nb-muted">Aucun projet. Créez-en un avec « Nouveau projet ».</p>
      ) : null}

      <ul className="nb-project-list" data-testid="project-list">
        {(projects ?? []).map((project) => (
          <li key={project.id} className="nb-project-item" data-testid={`project-item-${project.id}`}>
            {renamingId === project.id ? (
              <input
                ref={renameInputRef}
                className="nb-project-rename"
                aria-label={`Nom du projet ${project.name}`}
                value={renameValue}
                maxLength={80}
                data-testid={`project-rename-input-${project.id}`}
                onChange={(event) => setRenameValue(event.target.value)}
                onBlur={() => void commitRename(project.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') setRenamingId(null);
                }}
              />
            ) : (
              <Link to={`/projects/${project.id}`} data-testid={`project-name-${project.id}`}>
                {project.name}
              </Link>
            )}
            <span className="nb-project-meta nb-muted">
              {project.documentCount} document{project.documentCount > 1 ? 's' : ''} · modifié le{' '}
              {formatDate(project.updatedAt)}
            </span>
            <span className="nb-spacer" style={{ flex: 1 }} />
            <Button
              small
              onClick={() => {
                setRenamingId(project.id);
                setRenameValue(project.name);
              }}
              data-testid={`project-rename-${project.id}`}
            >
              Renommer
            </Button>
            <Button
              small
              onClick={() => void handleDelete(project)}
              data-testid={`project-delete-${project.id}`}
            >
              Supprimer
            </Button>
          </li>
        ))}
      </ul>
    </main>
  );
}