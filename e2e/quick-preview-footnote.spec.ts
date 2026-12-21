/**
 * Régression — bug utilisateur 2026-12-20 : « Sur l'aperçu rapide le lien
 * de la note de bas de page fait planter l'aperçu. »
 *
 * Cause : dans l'iframe sandboxée (`allow-same-origin` uniquement), un clic
 * sur un lien naviguait l'iframe elle-même et remplaçait le srcDoc —
 * l'aperçu « plantait » (page externe à la place du document).
 *
 * Correctif (`guardPreviewClick`, QuickPreview.tsx) : les clics sont
 * interceptés côté parent — lien externe → nouvel onglet ; ancre interne
 * (`#fn1`) → défilement dans l'aperçu ; l'aperçu reste intact.
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const RUN_STAMP = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const EMAIL = `fn-${RUN_STAMP}@example.test`;
const PASSWORD = 'footnote-e2e-123';

test('note de bas de page avec lien : aperçu intact, lien en nouvel onglet', async ({
  page,
  context,
}) => {
  await page.goto('/register');
  await page.fill('#register-pseudo', 'Footnote Regress');
  await page.fill('#register-email', EMAIL);
  await page.fill('#register-password', PASSWORD);
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  // Projet → éditeur (D17 : redirection directe vers le document).
  // D18 : compte neuf → session vierge, on crée le premier projet.
  await ensureFirstProject(page);
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });

  // Note de bas de page contenant un lien externe.
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await editor.fill('Un texte avec une note[^1].\n\n[^1]: Voir [ce lien](https://example.com).\n');

  // L'aperçu rapide se rend et contient la note (polling < 8 s).
  const frame = page.frameLocator('[data-testid="quick-iframe"]');
  await expect(frame.locator('text=Voir ce lien')).toBeVisible({ timeout: 30_000 });

  // --- Clic sur le lien EXTERNE de la note ---
  const popupPromise = context.waitForEvent('page');
  await frame.locator('a[href="https://example.com"]').click();

  // Le lien s'ouvre dans un NOUVEL onglet…
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/example\.com/);
  await popup.close();

  // …et l'aperçu reste INTACT (le srcDoc n'a pas été remplacé).
  await expect(frame.locator('text=Voir ce lien')).toBeVisible();
  await expect(frame.locator('text=Un texte avec une note')).toBeVisible();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/);

  // --- Clic sur l'ancre interne (renvoi de la note, #fn1) ---
  const pagesAfter = context.pages().length;
  await frame.locator('a[href="#fn1"]').first().click();
  // Pas de nouvel onglet ; l'aperçu continue de rendre le document.
  await page.waitForTimeout(500);
  expect(context.pages().length).toBe(pagesAfter);
  await expect(frame.locator('text=Voir ce lien')).toBeVisible();
});