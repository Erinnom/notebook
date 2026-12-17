/**
 * `/projects/:id` — REDIRECTION directe vers un éditeur (décision D17 :
 * l'étape intermédiaire « Mes documents » est supprimée).
 *
 * - Projet non vide → `/doc/<dernier>` (le document LE PLUS RÉCEMMENT
 *   modifié : `listDocuments` est trié `updated_at DESC` côté server) ;
 * - Projet vide → création d'un document « Sans titre » DANS le projet puis
 *   ouverture (même logique que l'ancien bouton « Nouveau document ») ;
 * - Projet introuvable (ou d'autrui) → message + retour « Mes Projets ».
 *
 * La vue liste (documents + corbeille) de l'ancien ProjectPage disparaît :
 * l'arborescence des documents vit dans la TreeSidebar de la page document,
 * et « Nouveau document » est disponible depuis DocPage.
 */

import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { api } from '../api';
import { errorMessage } from '../api/client';
import { ErrorNotice, Spinner } from '../components/ui';

export function ProjectRedirectPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      try {
        // Premier élément = document le plus récemment modifié (tri server).
        const page = await api.listDocuments({ projectId: id, limit: 1 }, controller.signal);
        if (cancelled) return;
        const first = page.items[0];
        if (first) {
          navigate(`/doc/${first.id}`, { replace: true });
          return;
        }
        // Projet vide → « Sans titre » créé dans CE projet (D17).
        const doc = await api.createDocument({ title: 'Sans titre', projectId: id }, controller.signal);
        if (!cancelled) navigate(`/doc/${doc.id}`, { replace: true });
      } catch (redirectError) {
        if (!cancelled && !controller.signal.aborted) setError(errorMessage(redirectError));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id, navigate]);

  if (error) {
    return (
      <main className="nb-page" data-testid="project-redirect-error">
        <ErrorNotice message={error} />
        <Link to="/dashboard" className="nb-btn" style={{ marginTop: '0.75rem' }}>
          Retour à mes projets
        </Link>
      </main>
    );
  }

  return (
    <main className="nb-page" data-testid="project-redirect">
      <Spinner label="Ouverture du projet" />
    </main>
  );
}