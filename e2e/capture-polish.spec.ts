/**
 * Captures des états de polish interaction (skill ux-polish, 2026-12-19) :
 *  1. squelette de chargement DIFFÉRÉ (GET /api/projects ralenti à 2,5 s →
 *     le placeholder calé sur le gabarit de la liste apparaît après le
 *     seuil de 300 ms) ;
 *  2. toast de succès après création d'un projet ;
 *  3. micro-soulèvement au survol d'une ligne de projet ;
 *  4. état vide conçu — l'état initial réel d'un compte neuf (exigence
 *     2026-12-21 : aucun projet pré-créé) ; ici capturé via une réponse
 *     mockée vide après suppression des projets.
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test capture-polish.spec.ts
 */

import { expect, test } from '@playwright/test';

test('captures : squelette, toast de succès, survol, état vide', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription → « Mes Projets » vide (compte neuf), puis création du
  //    premier projet « Mes documents » pour la suite des captures.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Capture Polish ${stamp}`);
  await page.fill('#register-email', `polish-${stamp}@example.test`);
  await page.fill('#register-password', 'capture-polish-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
  await expect(page.getByTestId('projects-empty')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('projects-empty').getByRole('button', { name: 'Nouveau projet' }).click();
  await page.fill('[data-testid="new-project-name"]', 'Mes documents');
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-list')).toContainText('Mes documents', { timeout: 30_000 });

  // b) Squelette différé : GET /api/projects ralenti — au rechargement,
  //    rien avant 300 ms, puis le placeholder prend la place de la liste.
  await page.route('**/api/projects', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    // La navigation peut avoir clos la requête entre-temps : le continue
    // tardif n'est alors plus qu'un no-op.
    await route.continue().catch(() => undefined);
  });
  await page.reload();
  await expect(page.getByTestId('project-skeleton')).toBeVisible({ timeout: 5_000 });
  await page.screenshot({ path: 'test-results/polish-1-squelette.png' });
  await page.unroute('**/api/projects');
  await expect(page.getByTestId('project-list')).toContainText('Mes documents', { timeout: 10_000 });

  // c) Toast de succès : création d'un projet.
  await page.getByRole('button', { name: 'Nouveau projet' }).first().click();
  await page.fill('#new-project-name', 'Projet capturé');
  await page.getByTestId('project-create-submit').click();
  await expect(page.locator('.nb-toast--success')).toContainText('créé.', { timeout: 10_000 });
  await page.screenshot({ path: 'test-results/polish-2-toast-succes.png' });

  // d) Survol : micro-soulèvement de la ligne (hover restreint aux pointeurs).
  await page.locator('[data-testid="project-list"] li').first().hover();
  await page.screenshot({ path: 'test-results/polish-3-survol.png' });

  // e) État vide : réponse mockée vide (même état que le compte neuf).
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    }),
  );
  await page.reload();
  await expect(page.getByTestId('projects-empty')).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: 'test-results/polish-4-etat-vide.png' });

  await context.close();
});