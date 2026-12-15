/**
 * Configuration Playwright — parcours utilisateur complet contre la stack
 * `docker compose up` (Caddy → server → worker → pg → redis, builds prod).
 *
 * - `baseURL` : `${PUBLIC_URL}` (ex. http://localhost:18080 sur un hôte
 *   rootless avec ports mappables) ; défaut http://localhost (ports 80/443).
 * - 1 seul worker : la stack est partagée et les comptes sont créés par les
 *   tests eux-mêmes (préfixe e2e-<horodatage>), pas de parallélisme nécessaire.
 * - chromium uniquement (navigateur de la cible ; aucune autre matrice).
 */

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.PUBLIC_URL ?? 'http://localhost',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  timeout: 180_000,
  expect: { timeout: 30_000 },
});