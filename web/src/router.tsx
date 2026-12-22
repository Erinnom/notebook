/**
 * Routage SPA (react-router 8, API `createBrowserRouter`).
 *
 * - `/`            → redirect /dashboard
 * - `/login`       → connexion (publique)
 * - `/register`    → inscription (publique)
 * - `/launchpad`   → assistant de premier lancement (instance vide — D24)
 * - `/dashboard`   → « Mes Projets » (session requise, décision D16)
 * - `/projects/:id`→ REDIRECTION vers `/doc/<dernier>` (décision D17 :
 *                    l'étape intermédiaire « Mes documents » est supprimée ;
 *                    projet vide → création « Sans titre »)
 * - `/doc/:id`     → éditeur + aperçus (session requise)
 * - `/share/:id`   → gestion des partages DU PROJET (session requise)
 * - `/admin`       → panneau d'administration (session + isAdmin)
 * - `/s/:token`    → accès invité par lien (public)
 * - `*`            → 404
 *
 * `RequireAuth` redirige vers /login en mémorisant la page d'origine.
 */

import { createBrowserRouter, Navigate } from 'react-router';

import { RequireAuth } from './auth';
import { AppShell } from './components/AppShell';
import { AdminPage } from './pages/AdminPage';
import { DocPage } from './pages/DocPage';
import { GuestPage } from './pages/GuestPage';
import { LaunchpadPage } from './pages/LaunchpadPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProjectRedirectPage } from './pages/ProjectRedirect';
import { ProjectsPage } from './pages/ProjectsPage';
import { RegisterPage } from './pages/RegisterPage';
import { ShareManagePage } from './pages/ShareManagePage';

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      // Entrée unique : l'assistant vérifie l'état de l'instance et redirige
      // (instance vide → assistant ; sinon /dashboard ou /login).
      { index: true, element: <Navigate to="/launchpad" replace /> },
      { path: 'login', element: <LoginPage /> },
      { path: 'register', element: <RegisterPage /> },
      // Assistant de premier lancement (instance vide — décision D24) :
      // crée L'administrateur. Public : si l'instance n'est plus vide, la
      // page redirige vers /dashboard (session) ou /login.
      { path: 'launchpad', element: <LaunchpadPage /> },
      {
        path: 'dashboard',
        element: (
          <RequireAuth>
            <ProjectsPage />
          </RequireAuth>
        ),
      },
      {
        path: 'projects/:id',
        element: (
          <RequireAuth>
            <ProjectRedirectPage />
          </RequireAuth>
        ),
      },
      {
        path: 'doc/:id',
        element: (
          <RequireAuth>
            <DocPage />
          </RequireAuth>
        ),
      },
      {
        path: 'share/:id',
        element: (
          <RequireAuth>
            <ShareManagePage />
          </RequireAuth>
        ),
      },
      // Panneau d'administration (la page elle-même vérifie isAdmin et
      // redirige sinon — pas de garde séparée).
      {
        path: 'admin',
        element: (
          <RequireAuth>
            <AdminPage />
          </RequireAuth>
        ),
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  // Invité : hors AppShell — la page guest rend sa propre coque (bandeau +
  // éditeur), sans barre utilisateur (pas de session).
  { path: 's/:token', element: <GuestPage /> },
]);