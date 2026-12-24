/**
 * Régression 2026-12-24 : un bloc de code ne doit recevoir AUCUN squiggles
 * LanguageTool —
 *  1. ni sur son CONTENU (exclusion D22 : le code est vidé en espaces avant
 *     l'envoi à LT) ;
 *  2. ni sur ses LIGNES VIDÉES : les règles de style de LT (« espace
 *     répétée »…) se déclenchent sur les lignes vidées en espaces ; les
 *     diagnostics qui ne retombent QUE sur du vidé sont écartés côté client
 *     (`isBlankedMatch`), sinon squiggles parasites sur les clôtures.
 *
 * La prose fautive du même document DOIT rester signalée (le filtrage ne
 * doit pas avaler les vraies fautes).
 *
 * La stack doit tourner avec le service `languagetool` (compose).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test spellcheck-code.spec.ts
 */

import { expect, test } from '@playwright/test';

test('orthographe : aucun squiggles dans un bloc de code (contenu ni clôtures)', async ({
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

  // b) Prose fautive + bloc clôturé contenant des mots que LT signalerait
  //    s'il les voyait.
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(
    'le chat bonjoure\n\n```\nCaddy Fastify TLS reverse proxy\n```\n\napres le text.',
  );

  // c) Laisser passer le debounce (750 ms) + l'aller-retour LT.
  await page.waitForTimeout(5_000);

  const lintTexts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.cm-lintRange')).map((el) => el.textContent ?? ''),
  );

  // La prose fautive est bien signalée (le filtrage ne doit pas avaler
  // les vraies fautes).
  expect(lintTexts.some((t) => t.includes('bonjoure'))).toBe(true);
  // Le contenu du bloc de code n'est jamais envoyé à LT (D22).
  expect(lintTexts.some((t) => t.includes('Caddy'))).toBe(false);
  expect(lintTexts.some((t) => t.includes('Fastify'))).toBe(false);
  // Les lignes vidées (clôtures comprises) ne portent plus de squiggles
  // parasites : les matches entièrement tombés sur du vidé sont écartés.
  expect(lintTexts.some((t) => t.includes('```'))).toBe(false);
});