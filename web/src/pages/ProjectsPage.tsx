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
 * Compte neuf : la liste démarre VIDÉE (exigence utilisateur 2026-12-21) —
 * aucun projet pré-créé, l'état vide conçu ci-dessous est l'écran d'accueil.
 * « Mes documents » n'est créé à la demande que par la création d'un
 * document sans projectId (routes/documents).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import type { MemberRole, ProjectSummary, SharedProjectSummary } from '../api/types';
import { Button, ErrorNotice } from '../components/ui';
import { useToasts, ToastStack } from '../components/Toast';

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

/** Libellé du rôle d'adhésion (D26). */
export function roleLabel(role: MemberRole): string {
  if (role === 'write') return 'Lecture + écriture';
  if (role === 'manage') return 'Gestion';
  return 'Lecture seule';
}

/**
 * Drapeau retardé (perceived performance) : un chargement qui se résout
 * avant `delayMs` ne montre RIEN (un spinner fugitif est plus stressant
 * qu'apaisant) ; au-delà, le squelette — calé sur le gabarit de la liste —
 * prend le relais. La bascule évite aussi le saut de mise en page : le
 * squelette occupe exactement la zone de la liste réelle (zéro CLS).
 */
function useDelayedFlag(active: boolean, delayMs = 300): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}

export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  /** Projets reçus (« Partagés avec moi », D26). */
  const [shared, setShared] = useState<SharedProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  /** Identifiant du projet en cours de renommage (saisie en ligne). */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  /** Création en vol : fige le formulaire (pas de double POST). */
  const [submitting, setSubmitting] = useState(false);
  /** Suppression en vol : fige la ligne concernée (pas de double DELETE). */
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /** Quitter un projet partagé en vol. */
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const { toasts, push, dismiss } = useToasts();
  const showSkeleton = useDelayedFlag(projects === null);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const [list, sharedList] = await Promise.all([api.listProjects(), api.listSharedProjects()]);
      setProjects(list.items);
      setShared(sharedList.items);
    } catch (loadError) {
      setError(errorMessage(loadError));
      setProjects([]);
      setShared([]);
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
    if (name === '' || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.createProject({ name });
      setNewName('');
      setCreating(false);
      push(`Projet « ${name} » créé.`, 'success');
      await load();
    } catch (createError) {
      push(errorMessage(createError));
    } finally {
      setSubmitting(false);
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
    setDeletingId(project.id);
    try {
      await api.deleteProject(project.id);
      push('Projet supprimé.', 'success');
      await load();
    } catch (deleteError) {
      push(errorMessage(deleteError));
    } finally {
      setDeletingId(null);
    }
  };

  const handleLeave = async (project: SharedProjectSummary): Promise<void> => {
    if (!window.confirm(`Quitter le projet « ${project.name} » ? Vous perdrez l'accès à ses documents.`)) {
      return;
    }
    setLeavingId(project.id);
    try {
      await api.leaveProject(project.id);
      push(`Vous avez quitté « ${project.name} ».`, 'success');
      await load();
    } catch (leaveError) {
      push(errorMessage(leaveError));
    } finally {
      setLeavingId(null);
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
              disabled={submitting}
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
          <Button
            variant="primary"
            onClick={() => void handleCreate()}
            disabled={submitting}
            data-testid="project-create-submit"
          >
            Créer
          </Button>
          <Button
            onClick={() => {
              setCreating(false);
              setNewName('');
            }}
            disabled={submitting}
          >
            Annuler
          </Button>
        </div>
      ) : null}

      <ErrorNotice message={error} />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {projects === null && showSkeleton ? (
        /* Squelette retardé : trois lignes calées sur le gabarit réel
           (.nb-project-item) — aucune mise en page à réserver avant. */
        <ul className="nb-project-list" aria-hidden="true" data-testid="project-skeleton">
          {[0, 1, 2].map((index) => (
            <li key={index} className="nb-project-item">
              <span className="nb-skeleton-bar nb-skeleton-bar--title" />
              <span className="nb-skeleton-bar nb-skeleton-bar--meta" />
              <span className="nb-spacer" />
              <span className="nb-skeleton-bar nb-skeleton-bar--btn" />
            </li>
          ))}
        </ul>
      ) : null}

      {projects !== null && projects.length === 0 && (shared === null || shared.length === 0) ? (
        /* État vide conçu : titre + une phrase + UNE action primaire —
           jamais un simple « aucun résultat » abandonné à lui seul. */
        <div className="nb-empty" data-testid="projects-empty">
          <h2>Aucun projet pour l'instant</h2>
          <p className="nb-muted">
            Un projet regroupe vos documents, images et partages. Créez votre premier projet pour
            commencer.
          </p>
          <Button variant="primary" onClick={() => setCreating(true)}>
            Nouveau projet
          </Button>
        </div>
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
              disabled={deletingId === project.id}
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
              disabled={deletingId === project.id}
              onClick={() => void handleDelete(project)}
              data-testid={`project-delete-${project.id}`}
            >
              Supprimer
            </Button>
          </li>
        ))}
      </ul>

      {/* ---------------------------------------- Partagés avec moi (D26) */}
      {shared !== null && shared.length > 0 ? (
        <section style={{ marginTop: '1.5rem' }} aria-labelledby="shared-title">
          <h2 id="shared-title">Partagés avec moi</h2>
          <ul className="nb-project-list" data-testid="shared-project-list">
            {shared.map((project) => (
              <li key={project.id} className="nb-project-item" data-testid={`shared-item-${project.id}`}>
                <Link to={`/projects/${project.id}`} data-testid={`shared-name-${project.id}`}>
                  {project.name}
                </Link>
                <span className="nb-project-meta nb-muted">
                  par <strong>{project.ownerPseudo}</strong> ·{' '}
                  <span className="nb-badge" data-testid={`shared-role-${project.id}`}>
                    {roleLabel(project.role)}
                  </span>{' '}
                  · {project.documentCount} document{project.documentCount > 1 ? 's' : ''} · modifié
                  le {formatDate(project.updatedAt)}
                </span>
                <span className="nb-spacer" style={{ flex: 1 }} />
                <Button
                  small
                  disabled={leavingId === project.id}
                  onClick={() => void handleLeave(project)}
                  data-testid={`shared-leave-${project.id}`}
                >
                  {leavingId === project.id ? '…' : 'Quitter'}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}