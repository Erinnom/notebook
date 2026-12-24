/**
 * version.ts — version de l'application + dépôt GitHub.
 *
 * La version est LUE dans `web/package.json` au build (import JSON, Vite
 * natif) : le bump `chore(release)` des package.json la propage donc
 * automatiquement — aucune constante à syncer à la main.
 */

import pkg from '../package.json';

/** Version courante (ex. « 1.1.2 »), sans préfixe « v ». */
export const APP_VERSION: string = pkg.version;

/** Dépôt GitHub du projet (lien public — README). */
export const REPO_URL = 'https://github.com/Erinnom/notebook';