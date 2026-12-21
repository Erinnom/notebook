/**
 * Captures 1680×950 de la couche projets (décisions D16 + D17) :
 *  1. « Mes Projets » (/dashboard) — état vide conçu pour un compte neuf
 *     (exigence 2026-12-21 : aucun projet pré-créé), puis liste des projets
 *     après création du premier ;
 *  2. clic sur le projet → REDIRECTION directe vers l'éditeur (D17 : plus
 *     d'étape « Mes documents » ; projet vide → « Sans titre » créé et ouvert) ;
 *  3. page invité du PROJET partagé — arborescence des documents (décision
 *     D17 : un lien ouvre tout le projet).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test capture-projects.spec.ts
 */

import { expect, test } from '@playwright/test';

test('captures : « Mes Projets » + éditeur direct + page invité projet', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription → « Mes Projets » à VIDE (compte neuf : aucun projet
  //    pré-créé — état vide conçu), puis création du premier projet.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Capture Projets ${stamp}`);
  await page.fill('#register-email', `projets-${stamp}@example.test`);
  await page.fill('#register-password', 'capture-projets-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  await expect(page.getByRole('heading', { name: 'Mes Projets' })).toBeVisible();
  await expect(page.getByTestId('projects-empty')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('projects-empty').getByRole('button', { name: 'Nouveau projet' }).click();
  await page.fill('[data-testid="new-project-name"]', 'Mes documents');
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-list')).toContainText('Mes documents', { timeout: 30_000 });
  await page.screenshot({ path: 'test-results/projects-1-mes-projets.png' });

  // b) Clic sur le projet → REDIRECTION directe vers l'éditeur (D17) : le
  //    projet vide reçoit un « Sans titre » et l'éditeur s'ouvre.
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
  await page.screenshot({ path: 'test-results/projects-2-editeur-direct.png' });

  // c) Partage du PROJET → page invité avec l'arborescence des documents.
  await page.getByTestId('share-project').click();
  await expect(page.getByRole('heading', { name: /Partages —/ })).toBeVisible();
  await page.selectOption('#share-role', 'read');
  await page.getByRole('button', { name: 'Créer le lien' }).click();
  const tokenBox = page.getByTestId('created-token');
  await expect(tokenBox).toBeVisible();
  const shareUrl = (await tokenBox.innerText()).trim();
  const token = new URL(shareUrl, 'http://x').pathname.split('/').pop()!;

  const guestContext = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const guestPage = await guestContext.newPage();
  await guestPage.goto(`/s/${token}`);
  await guestPage.fill('#guest-pseudo', 'Invité capture');
  await guestPage.getByRole('button', { name: 'Rejoindre' }).click();
  await expect(guestPage.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
  // Arborescence ouverte (viewport ≥ 1280) : section Documents du projet.
  await expect(guestPage.getByTestId('tree-documents')).toBeVisible({ timeout: 15_000 });
  await guestPage.screenshot({ path: 'test-results/projects-3-invite-projet.png' });

  await guestContext.close();
  await context.close();
});