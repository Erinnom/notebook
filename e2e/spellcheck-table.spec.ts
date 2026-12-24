/**
 * Régression 2026-12-24 (D37) : la STRUCTURE d'un tableau GFM (ligne de
 * séparation `|:---|:---|---:|`) ne doit recevoir AUCUN squiggles
 * LanguageTool — les `:` d'alignement déclenchaient la règle française
 * « les deux-points sont précédés d'une espace insécable ». Le CONTENU des
 * cellules et la prose autour restent vérifiés.
 *
 * La stack doit tourner avec le service `languagetool` (compose).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test spellcheck-table.spec.ts
 */

import { expect, test } from '@playwright/test';

test('orthographe : structure du tableau non soulignée, cellules vérifiées', async ({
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

  // b) Le tableau exact de la capture utilisateur + une faute hors tableau.
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(
    '# Tableaux\n\n| Outil | Usage | Licence | Note |\n|:---|:---|:---|---:|\n' +
      '| Wireshark | Analyse réseau | GPL | 4,5 |\n| Nmap | Scan de ports | NPSL | 4,8 |\n' +
      '| Ghidra | Rétro-ingénierie | Apache 2.0 | 4,7 |\n\n' +
      ': Exemple de tableau avec alignements différents.\n\n' +
      'le chat bonjoure.',
  );

  // c) Laisser passer le debounce (750 ms) + l'aller-retour LT.
  await page.waitForTimeout(5_000);

  const lintTexts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.cm-lintRange')).map((el) => el.textContent ?? ''),
  );

  // La faute hors tableau est bien signalée.
  expect(lintTexts.some((t) => t.includes('bonjoure'))).toBe(true);
  // Aucun squiggles sur la structure : ni deux-points d'alignement, ni
  // tirets de séparation.
  expect(lintTexts.some((t) => t.includes(':'))).toBe(false);
  expect(lintTexts.some((t) => t.includes('-'))).toBe(false);
});