/**
 * Régression 2026-12-24 (D35) : les mathématiques TeX ne doivent recevoir
 * AUCUN squiggles LanguageTool — display `$$…$$` (multi-lignes) comme
 * inline `$…$`, conformément aux règles pandoc `tex_math_dollars`.
 * La prose fautive du même document DOIT rester signalée (le vidage ne
 * doit pas avaler les vraies fautes), et les règles de style LT sur les
 * lignes vidées (D34) ne doivent pas laisser de squiggles parasites sur
 * les `$`.
 *
 * La stack doit tourner avec le service `languagetool` (compose).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test spellcheck-math.spec.ts
 */

import { expect, test } from '@playwright/test';

test('orthographe : aucun squiggles dans les math (display + inline)', async ({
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

  // b) Prose fautive + l'exemple utilisateur : display multi-lignes puis
  //    inline sur la même ligne que la clôture du display.
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(
    'le chat bonjoure\n\n$$\n\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$ et $E = mc^2$\n\napres le text.',
  );

  // c) Laisser passer le debounce (750 ms) + l'aller-retour LT.
  await page.waitForTimeout(5_000);

  const lintTexts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.cm-lintRange')).map((el) => el.textContent ?? ''),
  );

  // La prose fautive est bien signalée.
  expect(lintTexts.some((t) => t.includes('bonjoure'))).toBe(true);
  // Aucun token mathématique signalé (ni contenu, ni dollars, ni « et »
  // alourdi par une règle de style sur du vidé).
  const mathPattern = /(int|frac|sqrt|infty|mc|\bE\b|dx|\$)/;
  expect(lintTexts.some((t) => mathPattern.test(t))).toBe(false);
});