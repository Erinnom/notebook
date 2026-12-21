/**
 * Captures 1680×950 du thème sombre (bascule utilisateur 2026-12-16) :
 *  1. « Mes Projets » (/dashboard) en thème sombre ;
 *  2. page document en thème sombre (éditeur « vim » + entourage sombre ;
 *     l'aperçu rapide reste « papier blanc » — choix assumé).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test capture-theme.spec.ts
 */

import { expect, test } from '@playwright/test';

test('captures : dashboard + page document en thème sombre', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription → « Mes Projets » vide (compte neuf), création du premier
  //    projet, puis bascule en thème sombre.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Capture Theme ${stamp}`);
  await page.fill('#register-email', `theme-${stamp}@example.test`);
  await page.fill('#register-password', 'capture-theme-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  await expect(page.getByRole('heading', { name: 'Mes Projets' })).toBeVisible();
  await expect(page.getByTestId('projects-empty')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('projects-empty').getByRole('button', { name: 'Nouveau projet' }).click();
  await page.fill('[data-testid="new-project-name"]', 'Mes documents');
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-list')).toContainText('Mes documents', { timeout: 30_000 });
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: 'test-results/theme-1-dashboard-sombre.png' });

  // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
  // projet vide → « Sans titre » créé dans le projet puis ouvert).
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
  await expect(page.locator('.nb-editor-host')).toHaveAttribute('data-editor-theme', 'dark');
  // Contenu réaliste pour la capture (titres, emphase, code, citation).
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(
    '# Document de capture\n\nUn paragraphe avec **du gras** et *de l\'emphase*.\n\n`du code inline` et une citation.\n',
    { delay: 5 },
  );
  await page.screenshot({ path: 'test-results/theme-2-document-sombre.png' });

  await context.close();
});