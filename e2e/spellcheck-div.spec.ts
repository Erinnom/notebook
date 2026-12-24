/**
 * Régression 2026-12-24 (D36) : les LIGNES DE MARQUEUR des divs pandoc
 * (`::: note`, `::: {.info}`, clôture `:::`) ne doivent recevoir AUCUN
 * squiggles LanguageTool (les `::` déclenchaient la règle française « les
 * deux-points sont précédés d'une espace insécable »), alors que le TEXTE
 * À L'INTÉRIEUR du div doit subir la correction orthographique — les fautes
 * du contenu restent signalées.
 *
 * La stack doit tourner avec le service `languagetool` (compose).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test spellcheck-div.spec.ts
 */

import { expect, test } from '@playwright/test';

test('orthographe : marqueurs ::: non soulignés, contenu du div vérifié', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription → création projet + document (clic = éditeur direct, D17).
  await page.goto('/register');
  await page.fill('#register-pseudo', `Probe ${stamp}`);
  await page.fill('#register-email', `probe-${stamp}@example.test`);
  await page.fill('#register-password', 'probe-123456');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
  await page
    .getByTestId('projects-empty')
    .getByRole('button', { name: 'Nouveau projet' })
    .click();
  await page.fill('[data-testid="new-project-name"]', 'Probe');
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-list')).toContainText('Probe', { timeout: 15_000 });

  await page.locator('[data-testid="project-list"] a', { hasText: 'Probe' }).click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

  // b) Div pandoc : faute dans le CONTENU + prose fautive autour.
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(
    'Avant.\n\n::: note\nle chat bonjoure dans le callout\n:::\n\nApres.',
  );

  // c) Laisser passer le debounce (750 ms) + l'aller-retour LT.
  await page.waitForTimeout(5_000);

  const lintTexts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.cm-lintRange')).map((el) => el.textContent ?? ''),
  );

  // Le contenu du div est bien vérifié : la faute y est signalée.
  expect(lintTexts.some((t) => t.includes('bonjoure'))).toBe(true);
  // Aucun squiggles sur les marqueurs ::: (ni ouverture ni clôture).
  expect(lintTexts.some((t) => t.includes(':'))).toBe(false);
});