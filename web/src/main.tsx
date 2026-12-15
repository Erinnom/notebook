/**
 * Point d'entrée : StrictMode > AuthProvider > RouterProvider.
 * La feuille de style globale est importée ici (bundle unique, pas de CSS
 * modules — voir styles.css).
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';

import { AuthProvider } from './auth';
import { router } from './router';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('#root introuvable — vérifier index.html');

createRoot(container).render(
  <StrictMode>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </StrictMode>,
);