/**
 * Thème clair / sombre de l'application (bascule utilisateur 2026-12-16).
 *
 * Mécanisme : store externe minimal + `useSyncExternalStore` (PAS de contexte
 * React) — choix argumenté : l'état est consumed par l'AppShell, le bandeau
 * invité ET l'éditeur, qui sont rendus hors de toute hiérarchie de Provider
 * commune (GuestPage rend sa propre coque) et par des tests qui montent les
 * composants directement. Un hook adossé à un store module-level évite de
 * câbler un `<ThemeProvider>` dans le routeur et dans chaque test.
 *
 * Persistance : `localStorage['nb.theme']` ('light' | 'dark'). Valeur
 * initiale (aucune clé stockée) : préférence système
 * `prefers-color-scheme: dark`, sinon 'light'. L'attribut `data-theme` est
 * posé sur `document.documentElement` ; en production, le script inline
 * d'`index.html` le pose AVANT le premier paint (pas de flash) — l'application
 * ici est le repli (tests jsdom, tout chemin sans ce script).
 */

import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'nb.theme';

type Listener = () => void;

const listeners = new Set<Listener>();

/** Lit la clé stockée ; repli : préférence système, sinon clair. */
function readInitialTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Stockage indisponible (mode privé…) : préférence système.
  }
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

/** Pose `data-theme` sur la racine du document (les styles en dérivent). */
function applyToDom(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

let current: Theme = 'light';
let initialized = false;

function init(): void {
  if (initialized) return;
  initialized = true;
  current = readInitialTheme();
  applyToDom(current);
}

init();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Theme {
  return current;
}

/** Établit le thème : persistance, DOM, notification des abonnés. */
export function setTheme(theme: Theme): void {
  current = theme;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Stockage indisponible : le thème reste appliqué pour la session.
  }
  applyToDom(theme);
  emit();
}

/** Bascule clair ↔ sombre. */
export function toggleTheme(): void {
  setTheme(current === 'dark' ? 'light' : 'dark');
}

/**
 * Réinitialise le store (TESTS uniquement) : relit localStorage et la
 * préférence système, comme au chargement d'une page fraîche.
 */
export function resetTheme(): void {
  initialized = false;
  init();
  emit();
}

/**
 * Hook public : `{ theme, setTheme, toggleTheme }`. `theme` est l'état courant
 * (abonné au store — un toggle re-rend le composant appelant).
 */
export function useTheme(): { theme: Theme; setTheme: (theme: Theme) => void; toggleTheme: () => void } {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { theme, setTheme, toggleTheme };
}