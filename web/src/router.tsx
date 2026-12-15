/**
 * Routage SPA (react-router 8, API `createBrowserRouter`).
 *
 * - `/`            → redirect /dashboard
 * - `/login`       → connexion (publique)
 * - `/register`    → inscription (publique)
 * - `/dashboard`   → liste des documents (session requise)
 * - `/doc/:id`     → éditeur + aperçus (session requise)
 * - `/share/:id`   → gestion des partages (session requise)
 * - `/s/:token`    → accès invité par lien (public)
 * - `*`            → 404
 *
 * `RequireAuth` redirige vers /login en mémorisant la page d'origine.
 */

import { createBrowserRouter, Navigate } from 'react-router';

import { RequireAuth } from './auth';
import { AppShell } from './components/AppShell';
import { DashboardPage } from './pages/DashboardPage';
import { DocPage } from './pages/DocPage';
import { GuestPage } from './pages/GuestPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { ShareManagePage } from './pages/ShareManagePage';

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: 'login', element: <LoginPage /> },
      { path: 'register', element: <RegisterPage /> },
      {
        path: 'dashboard',
        element: (
          <RequireAuth>
            <DashboardPage />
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
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  // Invité : hors AppShell — la page guest rend sa propre coque (bandeau +
  // éditeur), sans barre utilisateur (pas de session).
  { path: 's/:token', element: <GuestPage /> },
]);