/**
 * Coque applicative : barre supérieure + zone de contenu (<Outlet/>).
 * La barre affiche l'utilisateur courant et sa déconnexion ; les pages
 * publiques (invité `/s/:token`) rendent la même coque sans session.
 *
 * Accessibilité (refonte design 2026-12-17) : lien d'évitement en premier
 * élément focusable (WCAG 2.4.1) et focus déplacé vers la zone de contenu à
 * chaque changement de route (SPA : sinon le focus reste sur l'élément qui
 * a déclenché la navigation, souvent démonté).
 */

import { useEffect, useRef } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';

import { useAuth } from '../auth';
import { ThemeToggle } from './ThemeToggle';
import { VersionStamp } from './VersionStamp';

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const firstRender = useRef(true);

  // Focus « SPA » : au changement de pathname, déplacer le focus vers le
  // contenu principal (premier rendu exclu : ne pas voler le focus initial).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.getElementById('contenu')?.focus({ preventScroll: true });
  }, [location.pathname]);

  const handleLogout = async (): Promise<void> => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="nb-app">
      <a className="nb-skip-link" href="#contenu">
        Aller au contenu
      </a>
      <header className="nb-topbar">
        <Link to={user ? '/dashboard' : '/'} className="nb-brand">
          Notebook
        </Link>
        <span className="nb-spacer" />
        {/* Bascule thème clair/sombre : visible pour TOUT le monde (pages
            publiques comprises — login/register passent par cette coque). */}
        <ThemeToggle />
        {user ? (
          <>
            {user.isAdmin ? (
              <Link to="/admin" className="nb-muted" data-testid="topbar-admin">
                Administration
              </Link>
            ) : null}
            <span className="nb-muted" data-testid="topbar-user">
              {user.pseudo}
            </span>
            <button type="button" className="nb-btn nb-btn--small" onClick={() => void handleLogout()}>
              Se déconnecter
            </button>
          </>
        ) : null}
        {/* Version + dépôt GitHub — en DERNIER position (discrétion :
            n'intercepte aucun contrôle principal), exigence 2026-12-24. */}
        <VersionStamp />
      </header>
      {/* Zone de contenu : second enfant flex de la coque — remplit l'espace
          sous le topbar et porte le scroll interne des pages (la coque, elle,
          ne scrolle pas). Cible du lien d'évitement (#contenu). */}
      <div className="nb-app-content" id="contenu" tabIndex={-1}>
        <Outlet />
      </div>
    </div>
  );
}