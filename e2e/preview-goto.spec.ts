/**
 * Exigence utilisateur 2026-12-21 : « Lorsque je double clic sur un élément
 * du visuel compilé (rapide et fidèle) alors l'éditeur place mon curseur
 * exactement là dans le code markdown. » (décision D20)
 *
 * Deux parcours, un par aperçu :
 *  - RAPIDE : double-clic sur le `<strong>` « noir » de l'iframe → le mot
 *    sélectionné + le contexte de bloc sont résolus en offset (source-map.ts)
 *    → le curseur se pose DEVANT « noir » ; frapper « Z» produit « Znoir ».
 *  - FIDÈLE : la couche de texte invisible du PDF rend les items cliquables ;
 *    double-clic sur l'item « noir » → même résolution → « Znoir ».
 *
 * Le test frappe un caractère : c'est la preuve que le curseur est EXACTEMENT
 * à la position résolue (pas seulement « quelque part dans la ligne »).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test preview-goto.spec.ts
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const RUN_STAMP = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const PASSWORD = 'goto-e2e-123456';

const CONTENT = '# Rapport de sonde\n\nLe chat **noir** traverse la pelouse.\n';

/** Inscription + premier projet (D18 : session vierge) + ouverture du document. */
async function openFreshDoc(page: import('@playwright/test').Page, stamp: string) {
  await page.goto('/register');
  await page.fill('#register-pseudo', `Goto ${stamp}`);
  await page.fill('#register-email', `goto-${stamp}@example.test`);
  await page.fill('#register-password', PASSWORD);
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
  await ensureFirstProject(page);
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
}

test('aperçu rapide : double-clic sur « noir » → curseur devant « noir » dans la source', async ({
  page,
}) => {
  await openFreshDoc(page, RUN_STAMP);

  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await editor.fill(CONTENT);

  // L'aperçu rapide rend le gras.
  const frame = page.frameLocator('[data-testid="quick-iframe"]');
  const strong = frame.locator('strong', { hasText: 'noir' });
  await expect(strong).toBeVisible({ timeout: 30_000 });

  // Double-clic sur le mot rendu → le gestionnaire résout l'offset et pose le
  // curseur dans l'éditeur (sélection + focus + défilement).
  await strong.dblclick();
  await page.keyboard.type('Z');

  // Preuve d'EXACTITUDE : le « Z » s'insère devant « noir », pas ailleurs.
  await expect(editor).toContainText('Znoir');
  // Et le reste du document est intact.
  await expect(editor).toContainText('traverse la pelouse.');
});

test('aperçu fidèle : double-clic sur l\'item PDF « noir » → curseur devant « noir »', async ({
  page,
}) => {
  const stamp = `${RUN_STAMP}f`;
  await openFreshDoc(page, stamp);

  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await editor.fill(CONTENT);

  // Onglet fidèle → rendu PDF MANUEL (exigence 2026-12-21).
  await page.getByRole('button', { name: 'Aperçu fidèle' }).click();
  await page.getByTestId('pdf-reload').click();

  // La couche de texte invisible contient un item « noir » (rendu en gras par
  // pandoc, donc item séparé). Attente du rendu complet (worker pandoc+xelatex).
  const span = page.locator('.nb-pdf-textlayer span', { hasText: /^noir$/ }).first();
  await expect(span).toBeVisible({ timeout: 120_000 });

  // Double-clic sur l'item → sélection native du mot + ligne reconstruite →
  // offset résolu → curseur dans l'éditeur.
  await span.dblclick();
  await page.keyboard.type('Z');

  await expect(editor).toContainText('Znoir');
  await expect(editor).toContainText('traverse la pelouse.');
});