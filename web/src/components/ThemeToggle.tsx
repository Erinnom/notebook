/**
 * Bouton de bascule thème clair / sombre (bascule utilisateur 2026-12-16).
 *
 * Accessibilité : `aria-pressed` = thème sombre actif, `aria-label` = l'action
 * proposée (« Passer au thème sombre/clair »), icônes soleil/lune décoratives
 * (`aria-hidden`). Utilisé dans la topbar (AppShell) ET le bandeau invité
 * (GuestPage) — les deux coques n'ont pas de Provider commun, le hook
 * `useTheme` (store module-level) suffit des deux côtés.
 */

import { useTheme } from '../theme';

const ICON_PROPS = {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

/** Lune (thème clair affiché → bascule vers sombre). */
function MoonIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

/** Soleil (thème sombre affiché → bascule vers clair). */
function SunIcon() {
  return (
    <svg {...ICON_PROPS}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      className="nb-btn nb-btn--small"
      onClick={toggleTheme}
      aria-pressed={isDark}
      aria-label={isDark ? 'Passer au thème clair' : 'Passer au thème sombre'}
      title={isDark ? 'Passer au thème clair' : 'Passer au thème sombre'}
      data-testid="theme-toggle"
    >
      {isDark ? <SunIcon /> : <MoonIcon />}
      <span>{isDark ? 'Clair' : 'Sombre'}</span>
    </button>
  );
}