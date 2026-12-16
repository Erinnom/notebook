/**
 * Captures 1680×950 de la couche projets (décision D16) :
 *  1. « Mes Projets » (/dashboard) — liste des projets (nom, compte de
 *     documents, date de modification) avec le projet par défaut « Mes
 *     documents » créé à la demande ;
 *  2. vue projet (/projects/:id) — les documents DU projet (titre, date)
 *     après création via « Nouveau document ».
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test capture-projects.spec.ts
 */

import { expect, test } from '@playwright/test';

test('captures : « Mes Projets » + vue projet avec documents', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription → « Mes Projets » (projet par défaut « Mes documents »
  //    créé à la demande par le server — premier GET /api/projects).
  await page.goto('/register');
  await page.fill('#register-pseudo', `Capture Projets ${stamp}`);
  await page.fill('#register-email', `projets-${stamp}@example.test`);
  await page.fill('#register-password', 'capture-projets-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  await expect(page.getByRole('heading', { name: 'Mes Projets' })).toBeVisible();
  await expect(page.getByTestId('project-list')).toContainText('Mes documents', { timeout: 30_000 });
  await page.screenshot({ path: 'test-results/projects-1-mes-projets.png' });

  // b) Vue projet avec documents : ouverture du projet par défaut →
  //    « Nouveau document » → retour sur la vue projet → capture.
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Nouveau document' }).click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });

  // Repli sur la vue projet (le document vient d'être créé dans CE projet).
  await page.goBack();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('project-doc-list')).toContainText('Sans titre', { timeout: 30_000 });
  await page.screenshot({ path: 'test-results/projects-2-vue-projet.png' });

  await context.close();
});