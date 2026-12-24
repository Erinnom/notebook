/**
 * VersionStamp — mention de la version + lien vers le dépôt GitHub, de
 * MANIÈRE DISCRÈTE (exigence utilisateur 2026-12-24 : « sur les pages il y
 * ait la mention de la version ainsi que le lien vers le repo github, de
 * manière discrète pour ne pas gêner l'utilisation »).
 *
 * Posé dans la topbar de l'AppShell (toutes les pages authentifiées et
 * publiques) et dans le bandeau invité (coque à part, hors AppShell) :
 * atténué (`.nb-stamp`), pleine opacité au survol/au focus — n'intercepte
 * ni le scroll ni les raccourcis, aucun espace volé aux contrôles.
 */

import { APP_VERSION, REPO_URL } from '../version';

/** Marque GitHub (silhouette) — SVG inline, aucune dépendance. */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" width="14" height="14">
      <path
        fill="currentColor"
        d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.92 1.13.16.18.68.55 1.16.45.02.64.02 1.3.02 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
      />
    </svg>
  );
}

/**
 * Tampon de version : `v<version>` + icône GitHub (lien nouvel onglet).
 * Le texte porte un `title` explicatif ; le lien est nommé pour les lecteurs
 * d'écran (« Dépôt GitHub », ouverture nouvel onglet annoncée).
 */
export function VersionStamp() {
  return (
    <span className="nb-stamp" data-testid="version-stamp">
      <span className="nb-stamp-version" title={`Version ${APP_VERSION}`}>
        v{APP_VERSION}
      </span>
      <a
        className="nb-stamp-repo"
        href={REPO_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Dépôt GitHub (nouvel onglet)"
        title="Dépôt GitHub"
      >
        <GitHubMark />
      </a>
    </span>
  );
}