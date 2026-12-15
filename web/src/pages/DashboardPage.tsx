/**
 * Tableau de bord : liste des documents (recherche + pagination curseur),
 * création, mise à la corbeille, accès aux partages.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import type { DocumentMeta } from '../api/types';
import { Button, ErrorNotice, Spinner } from '../components/ui';
import { useToasts, ToastStack } from '../components/Toast';

const SEARCH_DEBOUNCE_MS = 300;

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('fr-FR');
}

export function DashboardPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<DocumentMeta[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const { toasts, push, dismiss } = useToasts();
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    async (query: string, nextCursor?: string, append = false): Promise<void> => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const page = await api.listDocuments({
          q: query || undefined,
          cursor: nextCursor,
          limit: 20,
        });
        setItems((previous) => (append ? [...previous, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch (loadError) {
        setError(errorMessage(loadError));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  // Chargement initial + recherche débouncée (la recherche repart de zéro).
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      void load(search);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [search, load]);

  const handleCreate = async (): Promise<void> => {
    setCreating(true);
    setError(null);
    try {
      const doc = await api.createDocument({ title: 'Sans titre' });
      navigate(`/doc/${doc.id}`);
    } catch (createError) {
      setError(errorMessage(createError));
      setCreating(false);
    }
  };

  const handleDelete = async (doc: DocumentMeta): Promise<void> => {
    if (!window.confirm(`Mettre « ${doc.title} » à la corbeille ?`)) return;
    try {
      await api.deleteDocument(doc.id);
      setItems((previous) => previous.filter((item) => item.id !== doc.id));
    } catch (deleteError) {
      push(errorMessage(deleteError));
    }
  };

  return (
    <main className="nb-page">
      <div className="nb-row" style={{ marginBottom: '1rem' }}>
        <h1 style={{ margin: 0 }}>Mes documents</h1>
        <span className="nb-spacer" style={{ flex: 1 }} />
        <Button variant="primary" onClick={() => void handleCreate()} disabled={creating}>
          {creating ? 'Création…' : 'Nouveau document'}
        </Button>
      </div>

      <div className="nb-field" style={{ maxWidth: '420px' }}>
        <label htmlFor="dashboard-search">Rechercher</label>
        <input
          id="dashboard-search"
          type="search"
          placeholder="Titre ou contenu…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      <ErrorNotice message={error} />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {loading ? <Spinner /> : null}

      {!loading && items.length === 0 ? (
        <p className="nb-muted">Aucun document. Créez-en un avec « Nouveau document ».</p>
      ) : null}

      <ul className="nb-doc-list" data-testid="doc-list">
        {items.map((doc) => (
          <li key={doc.id} className="nb-doc-item">
            <Link to={`/doc/${doc.id}`}>{doc.title}</Link>
            <span className="nb-muted">modifié le {formatDate(doc.updatedAt)}</span>
            <span className="nb-spacer" style={{ flex: 1 }} />
            <Link className="nb-btn nb-btn--small" to={`/share/${doc.id}`}>
              Partages
            </Link>
            <Button small onClick={() => void handleDelete(doc)}>
              Corbeille
            </Button>
          </li>
        ))}
      </ul>

      {cursor ? (
        <Button onClick={() => void load(search, cursor, true)} disabled={loadingMore} style={{ marginTop: '0.75rem' }}>
          {loadingMore ? 'Chargement…' : 'Charger plus'}
        </Button>
      ) : null}
    </main>
  );
}