/**
 * Coque applicative : barre supérieure + zone de contenu (<Outlet/>).
 * La barre affiche l'utilisateur courant et sa déconnexion ; les pages
 * publiques (invité `/s/:token`) rendent la même coque sans session.
 */

import { Link, Outlet, useNavigate } from 'react-router';

import { useAuth } from '../auth';
import { ThemeToggle } from './ThemeToggle';

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async (): Promise<void> => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="nb-app">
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
            <span className="nb-muted" data-testid="topbar-user">
              {user.pseudo}
            </span>
            <button type="button" className="nb-btn nb-btn--small" onClick={() => void handleLogout()}>
              Se déconnecter
            </button>
          </>
        ) : null}
      </header>
      {/* Zone de contenu : second enfant flex de la coque — remplit l'espace
          sous le topbar et porte le scroll interne des pages (la coque, elle,
          ne scrolle pas). */}
      <div className="nb-app-content">
        <Outlet />
      </div>
    </div>
  );
}