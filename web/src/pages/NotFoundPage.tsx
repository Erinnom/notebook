/**
 * 404 — page introuvable.
 */

import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <main className="nb-page nb-page--narrow" style={{ textAlign: 'center' }}>
      <h1>Page introuvable</h1>
      <p className="nb-muted">Le lien est incorrect ou la page a été supprimée.</p>
      <Link to="/dashboard" className="nb-btn">
        Retour au tableau de bord
      </Link>
    </main>
  );
}