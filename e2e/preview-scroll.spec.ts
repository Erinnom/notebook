/**
 * L'aperçu rapide doit CONSERVER sa position de lecture : taper dans
 * l'éditeur déclenche un re-rendu (rechargement du srcDoc) qui ne doit
 * pas renvoyer l'aperçu en haut du document.
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test preview-scroll.spec.ts
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

/** scrollY du document dans l'iframe (same-origin : allow-same-origin). */
function scrollY(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => {
    const frame = document.querySelector(
      '[data-testid="quick-iframe"]',
    ) as HTMLIFrameElement | null;
    return frame?.contentWindow?.scrollY ?? -1;
  });
}

test('aperçu rapide : la position de lecture survit aux re-rendus', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  await page.goto('/register');
  await page.fill('#register-pseudo', `Scroll ${stamp}`);
  await page.fill('#register-email', `scroll-${stamp}@example.test`);
  await page.fill('#register-password', 'scroll-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  // D18 : compte neuf → session vierge, on crée le premier projet.
  await ensureFirstProject(page);
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

  // Document long : l'aperçu scrolle réellement.
  const paras = Array.from(
    { length: 60 },
    (_, i) => `Paragraphe ${i} — ligne de remplissage pour scroller.`,
  );
  await page.locator('.nb-editor-host .cm-content').first().click();
  await page.keyboard.type(paras.join('\n\n'), { delay: 1 });

  const iframeBody = page.frameLocator('[data-testid="quick-iframe"]').locator('body');
  await expect(iframeBody).toContainText('Paragraphe 59', { timeout: 60_000 });

  // Scroll tout en bas de la feuille.
  await page.evaluate(() => {
    const frame = document.querySelector(
      '[data-testid="quick-iframe"]',
    ) as HTMLIFrameElement;
    const win = frame.contentWindow;
    if (win) win.scrollTo(0, win.document.documentElement.scrollHeight);
  });
  await expect.poll(() => scrollY(page)).toBeGreaterThan(200);

  // Édition → nouveau rendu : la position doit être conservée.
  await page.locator('.nb-editor-host .cm-content').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' MARQUEUR-SYNC', { delay: 5 });
  await expect(iframeBody).toContainText('MARQUEUR-SYNC', { timeout: 60_000 });
  await expect.poll(() => scrollY(page), { timeout: 15_000 }).toBeGreaterThan(200);

  await context.close();
});