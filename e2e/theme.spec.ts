/**
 * Thème clair / sombre (bascule utilisateur 2026-12-16) :
 *  1. dashboard : bascule en sombre (`data-theme="dark"` sur <html>,
 *     localStorage `nb.theme`), persistance après rechargement (le script
 *     inline d'index.html le repose avant le premier paint), retour au clair ;
 *  2. page document : la bascule est disponible sur la coque document et
 *     l'éditeur suit le thème (`data-editor-theme`).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test theme.spec.ts
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const PASSWORD = 'theme-e2e-123';

/** Inscription via l'UI → atterrit sur /dashboard. */
async function register(page: import('@playwright/test').Page, prefix: string): Promise<void> {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  await page.goto('/register');
  await page.fill('#register-pseudo', `Theme ${prefix} ${stamp}`);
  await page.fill('#register-email', `theme-${prefix}-${stamp}@example.test`);
  await page.fill('#register-password', PASSWORD);
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
}

test.describe('thème clair / sombre', () => {
  test('dashboard : bascule sombre → persistance au rechargement → retour clair', async ({ page }) => {
    await register(page, 'dash');

    // État initial : clair (chromium par défaut, aucune préférence sombre).
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Bascule en sombre.
    const toggle = page.getByTestId('theme-toggle');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const stored = await page.evaluate(() => window.localStorage.getItem('nb.theme'));
    expect(stored).toBe('dark');

    // Rechargement : le thème est conservé (localStorage + script inline).
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark', { timeout: 30_000 });
    await expect(page.getByTestId('theme-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Retour au clair.
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => window.localStorage.getItem('nb.theme'))).toBe('light');
  });

  test('page document : la bascule est disponible et l\'éditeur suit le thème', async ({ page }) => {
    await register(page, 'doc');

    // D18 : compte neuf → session vierge, on crée le premier projet.
    await ensureFirstProject(page);
    // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
    // projet vide → « Sans titre » créé dans le projet puis ouvert).
    await page.locator('[data-testid="project-list"] a').first().click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

    // En thème clair : éditeur « simple ».
    await expect(page.locator('.nb-editor-host')).toHaveAttribute('data-editor-theme', 'light');

    // Bascule sombre depuis la page document.
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.nb-editor-host')).toHaveAttribute('data-editor-theme', 'dark');

    // Retour au clair (l'éditeur est recréé avec le thème sobre).
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('.nb-editor-host')).toHaveAttribute('data-editor-theme', 'light');
  });
});