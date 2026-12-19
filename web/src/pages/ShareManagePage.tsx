/**
 * Gestion des partages d'un PROJET (propriétaire) — décision D17 : le lien
 * ouvre TOUS les documents du projet, présents et à venir.
 * Créer un lien (rôle read/write + expiration optionnelle), copier l'URL,
 * révoquer (coupure WS immédiate côté server — contrat §5).
 */

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import type { ProjectSummary, Share, ShareRole } from '../api/types';
import { Button, ErrorNotice, Field, Spinner } from '../components/ui';
import { useToasts, ToastStack } from '../components/Toast';

function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'jamais';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

export function ShareManagePage() {
  const { id = '' } = useParams<{ id: string }>();
  const { toasts, push, dismiss } = useToasts();

  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [shares, setShares] = useState<Share[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [role, setRole] = useState<ShareRole>('read');
  const [expiresAt, setExpiresAt] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  /** Dernier lien créé : le jeton en clair n'est retourné QUE par ce POST. */
  const [lastCreated, setLastCreated] = useState<{ token: string; url?: string } | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      // Pas de GET /api/projects/:id : le projet est retrouvé dans le listing
      // (introuvable ou d'autrui → message + retour, comme l'ancien ProjectPage).
      const [list, listShares] = await Promise.all([api.listProjects(), api.listShares(id)]);
      const found = list.items.find((item) => item.id === id) ?? null;
      if (!found) {
        setLoadError('Projet introuvable.');
        return;
      }
      setProject(found);
      setShares(listShares.filter((share) => !share.revokedAt));
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const created = await api.createShare(id, {
        role,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      });
      setLastCreated({ token: created.token ?? '', url: created.url });
      setShares((previous) => [...previous, created]);
      setExpiresAt('');
      setRole('read');
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (share: Share): Promise<void> => {
    try {
      await api.revokeShare(id, share.id);
      setShares((previous) => previous.filter((item) => item.id !== share.id));
      push('Partage révoqué — les connexions concernées sont coupées.', 'success');
    } catch (error) {
      push(errorMessage(error));
    }
  };

  const handleCopy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      push('Lien copié.', 'success');
    } catch {
      push('Copie impossible — sélectionnez le lien manuellement.');
    }
  };

  if (loadError) {
    return (
      <main className="nb-page">
        <ErrorNotice message={loadError} />
        <Link to="/dashboard" className="nb-btn" style={{ marginTop: '0.75rem' }}>
          Retour au tableau de bord
        </Link>
      </main>
    );
  }

  if (!project) {
    return (
      <main className="nb-page">
        <Spinner label="Chargement" />
      </main>
    );
  }

  return (
    <main className="nb-page">
      <div className="nb-row" style={{ marginBottom: '1rem' }}>
        <h1 style={{ margin: 0 }} data-testid="share-page-title">
          Partages — {project.name}
        </h1>
        <span className="nb-spacer" style={{ flex: 1 }} />
        <Link className="nb-btn" to={`/projects/${project.id}`}>
          Ouvrir le projet
        </Link>
      </div>

      <p className="nb-muted" style={{ marginBottom: '1rem' }}>
        Un lien ouvre TOUT le projet : tous les documents ci-dessous, y compris ceux créés ensuite.
      </p>

      <ToastStack toasts={toasts} onDismiss={dismiss} />

      <section className="nb-card" aria-labelledby="share-create-title">
        <h2 id="share-create-title">Créer un lien</h2>
        <form onSubmit={(event) => void handleCreate(event)} noValidate>
          <ErrorNotice message={createError} />
          <Field label="Rôle" htmlFor="share-role">
            <select id="share-role" value={role} onChange={(event) => setRole(event.target.value as ShareRole)}>
              <option value="read">Lecture seule</option>
              <option value="write">Lecture + écriture</option>
            </select>
          </Field>
          <Field label="Expiration (optionnel)" htmlFor="share-expires">
            <input
              id="share-expires"
              type="datetime-local"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" disabled={creating}>
            {creating ? 'Création…' : 'Créer le lien'}
          </Button>
        </form>

        {lastCreated ? (
          <div style={{ marginTop: '0.9rem' }}>
            <p className="nb-muted">
              Lien à partager (le jeton n'est affiché qu'une fois) :
            </p>
            <div className="nb-token-box" data-testid="created-token">
              {lastCreated.url ?? `/s/${lastCreated.token}`}
            </div>
            <Button small onClick={() => void handleCopy(lastCreated.url ?? `/s/${lastCreated.token}`)} style={{ marginTop: '0.4rem' }}>
              Copier
            </Button>
          </div>
        ) : null}
      </section>

      <section style={{ marginTop: '1.25rem' }} aria-labelledby="share-list-title">
        <h2 id="share-list-title">Liens actifs ({shares.length})</h2>
        {shares.length === 0 ? <p className="nb-muted">Aucun partage actif.</p> : null}
        {shares.map((share) => (
          <div key={share.id} className="nb-share-item">
            <strong>{share.role === 'read' ? 'Lecture' : 'Lecture + écriture'}</strong>
            <span className="nb-muted">
              créé le {formatDate(share.createdAt)} · expire le {formatDate(share.expiresAt)}
              {share.lastUsedAt ? ` · utilisé le ${formatDate(share.lastUsedAt)}` : ''}
            </span>
            <span className="nb-spacer" style={{ flex: 1 }} />
            <Button small onClick={() => void handleRevoke(share)}>
              Révoquer
            </Button>
          </div>
        ))}
      </section>
    </main>
  );
}