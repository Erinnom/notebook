/**
 * Suppression de projet en CASCade (décision utilisateur 2026-12-18) :
 * deux projets, chacun avec un document ; on supprime l'un → le projet
 * disparaît, son document avec, l'autre projet est intact. La confirmation
 * annonce la perte des documents.
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test projects-delete.spec.ts
 */

import { expect, test } from '@playwright/test';

test("suppression d'un projet : cascade sur ses documents", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  await page.goto('/register');
  await page.fill('#register-pseudo', `Del ${stamp}`);
  await page.fill('#register-email', `del-${stamp}@example.test`);
  await page.fill('#register-password', 'del-123456');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  // Deux projets, chacun avec un document auto-créé (clic = éditeur direct, D17).
  for (const name of ['Projet A', 'Projet B']) {
    await page.locator('button', { hasText: 'Nouveau projet' }).first().click();
    await page.fill('[data-testid="new-project-name"]', name);
    await page.getByTestId('project-create-submit').click();
    await expect(
      page.locator('[data-testid="project-list"] li', { hasText: name }),
    ).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="project-list"] a', { hasText: name }).click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
  }

  // Projet A + Projet B (compte neuf : aucun projet pré-créé).
  await expect(page.locator('[data-testid="project-list"] li')).toHaveCount(2);

  // Suppression de Projet B : la confirmation annonce la perte.
  let dialogMessage = '';
  page.once('dialog', (dialog) => {
    dialogMessage = dialog.message();
    void dialog.accept();
  });
  await page
    .locator('[data-testid="project-list"] li', { hasText: 'Projet B' })
    .getByRole('button', { name: 'Supprimer' })
    .click();

  await expect(
    page.locator('[data-testid="project-list"] li', { hasText: 'Projet B' }),
  ).toHaveCount(0, { timeout: 15_000 });
  expect(dialogMessage).toContain('supprimés définitivement');

  // Projet A intact : toujours dans la liste, son document s'ouvre toujours.
  await expect(page.locator('[data-testid="project-list"] li')).toHaveCount(1);
  await page.locator('[data-testid="project-list"] a', { hasText: 'Projet A' }).click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });

  await context.close();
});