/**
 * Orthographe LanguageTool (décision D19, 2026-12-21) :
 *  1. compte neuf → « Mes Projets » vide → création projet + document
 *     (clic = éditeur direct, D17) ;
 *  2. saisie d'une faute → squiggles d'erreur (`.cm-lintRange-error`) ;
 *  3. clic sur la faute → tooltips LanguageTool → clic sur une suggestion
 *     → le texte est corrigé dans l'éditeur.
 *
 * La stack doit tourner avec le service `languagetool` (compose). Si le
 * proxy répond `available: false` (LT absent/mal démarré), le test est
 * IGNORÉ — la dégradation gracieuse est couverte par les tests serveur.
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test spellcheck.spec.ts
 */

import { expect, test } from '@playwright/test';

test("orthographe : squiggles + correction via la suggestion LanguageTool", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription → « Mes Projets » vide (compte neuf), création du projet.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Spellcheck ${stamp}`);
  await page.fill('#register-email', `spellcheck-${stamp}@example.test`);
  await page.fill('#register-password', 'spellcheck-12345');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
  await expect(page.getByTestId('projects-empty')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('projects-empty').getByRole('button', { name: 'Nouveau projet' }).click();
  await page.fill('[data-testid="new-project-name"]', 'Orthographe');
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-list')).toContainText('Orthographe', { timeout: 15_000 });

  // b) Sonde de disponibilité : /api/health porte l'état du proxy LT.
  //    LT met ~30-60 s à démarrer (JVM + modèles) — on patiente.
  let available = false;
  for (let attempt = 0; attempt < 12 && !available; attempt += 1) {
    available = await page
      .evaluate(async () => {
        const res = await fetch('/api/health');
        if (!res.ok) return false;
        const json = (await res.json()) as { spellcheck?: string };
        return json.spellcheck === 'ok';
      })
      .catch(() => false);
    if (!available) await page.waitForTimeout(5_000);
  }
  test.info().skip(!available, 'LanguageTool indisponible (dégradation gracieuse)');

  // c) Ouvrir le document (clic projet = éditeur direct, D17) et frapper.
  await page.locator('[data-testid="project-list"] a', { hasText: 'Orthographe' }).click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type('le chat bonjoure');

  // d) Les squiggles d'orthographe apparaissent (debounce 750 ms + aller-retour).
  const lintRange = page.locator('.cm-lintRange-error').first();
  await expect(lintRange).toBeVisible({ timeout: 30_000 });
  await expect(lintRange).toHaveText('bonjoure');

  // e) Clic sur la faute → tooltips → clic sur la suggestion → correction.
  await lintRange.click();
  const action = page.locator('.cm-tooltip-lint .cm-diagnosticAction').first();
  await expect(action).toBeVisible({ timeout: 10_000 });
  await action.click();
  await expect(editor).toContainText('le chat bonjour', { timeout: 10_000 });
  await expect(page.locator('.cm-lintRange-error')).toHaveCount(0, { timeout: 15_000 });
});