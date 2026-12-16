/**
 * Vue projet `/projects/:id` (décision D16) : les documents DU PROJET
 * uniquement (titre, date, ouverture, corbeille) + « Nouveau document »
 * (créé dans CE projet). Aucun écrasement inter-projets.
 *
 * Pas de GET /api/projects/:id côté server : la page retrouve le projet dans
 * le listing `GET /api/projects` (introuvable ou d'autrui → message + retour).
 */

import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import type { DocumentMeta, ProjectSummary } from '../api/types';
import { Button, ErrorNotice, Spinner } from '../components/ui';
import { useToasts, ToastStack } from '../components/Toast';

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

export function ProjectPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toasts, push, dismiss } = useToasts();

  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [projectState, setProjectState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [documents, setDocuments] = useState<DocumentMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Le projet doit exister (et appartenir à l'utilisateur) — sinon message.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    void api
      .listProjects(controller.signal)
      .then((list) => {
        if (cancelled) return;
        const found = list.items.find((item) => item.id === id) ?? null;
        setProject(found);
        setProjectState(found ? 'ready' : 'missing');
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) setProjectState('missing');
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id]);

  const loadDocuments = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const page = await api.listDocuments({ projectId: id, limit: 100 });
      setDocuments(page.items);
    } catch (loadError) {
      setError(errorMessage(loadError));
      setDocuments([]);
    }
  }, [id]);

  useEffect(() => {
    if (projectState !== 'ready') return;
    void loadDocuments();
  }, [projectState, loadDocuments]);

  const handleCreate = async (): Promise<void> => {
    setCreating(true);
    setError(null);
    try {
      // Création DANS CE projet (projectId explicite — décision D16).
      const doc = await api.createDocument({ title: 'Sans titre', projectId: id });
      navigate(`/doc/${doc.id}`);
    } catch (createError) {
      push(errorMessage(createError));
      setCreating(false);
    }
  };

  const handleDelete = async (doc: DocumentMeta): Promise<void> => {
    if (!window.confirm(`Mettre « ${doc.title} » à la corbeille ?`)) return;
    try {
      await api.deleteDocument(doc.id);
      setDocuments((previous) => (previous ?? []).filter((item) => item.id !== doc.id));
    } catch (deleteError) {
      push(errorMessage(deleteError));
    }
  };

  if (projectState === 'loading') {
    return (
      <main className="nb-page">
        <Spinner label="Chargement du projet" />
      </main>
    );
  }

  if (projectState === 'missing') {
    return (
      <main className="nb-page">
        <ErrorNotice message="Projet introuvable." />
        <Link to="/dashboard" className="nb-btn" style={{ marginTop: '0.75rem' }}>
          Retour à mes projets
        </Link>
      </main>
    );
  }

  return (
    <main className="nb-page">
      <nav className="nb-breadcrumb" aria-label="Fil d'Ariane" data-testid="project-breadcrumb">
        <Link to="/dashboard">Mes Projets</Link>
        <span aria-hidden="true"> › </span>
        <span aria-current="page">{project!.name}</span>
      </nav>

      <div className="nb-row" style={{ marginBottom: '1rem' }}>
        <h1 style={{ margin: 0 }} data-testid="project-title">
          {project!.name}
        </h1>
        <span className="nb-spacer" style={{ flex: 1 }} />
        <Button variant="primary" onClick={() => void handleCreate()} disabled={creating}>
          {creating ? 'Création…' : 'Nouveau document'}
        </Button>
      </div>

      <ErrorNotice message={error} />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {documents === null ? <Spinner /> : null}

      {documents !== null && documents.length === 0 ? (
        <p className="nb-muted">Aucun document dans ce projet. Créez-en un avec « Nouveau document ».</p>
      ) : null}

      <ul className="nb-doc-list" data-testid="project-doc-list">
        {(documents ?? []).map((doc) => (
          <li key={doc.id} className="nb-doc-item" data-testid={`project-doc-${doc.id}`}>
            <Link to={`/doc/${doc.id}`}>{doc.title}</Link>
            <span className="nb-muted">modifié le {formatDate(doc.updatedAt)}</span>
            <span className="nb-spacer" style={{ flex: 1 }} />
            <Button small onClick={() => void handleDelete(doc)}>
              Corbeille
            </Button>
          </li>
        ))}
      </ul>
    </main>
  );
}