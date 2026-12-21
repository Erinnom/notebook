/**
 * Capture du rendu « Notion » (brief styling 2026-12-16) :
 * inscription → nouveau document → collage d'un markdown riche → capture
 * 1680×950 (éditeur coloré + aperçu rapide worker). Les captures partent
 * dans test-results/ (gitignoré) ; lancer avec PUBLIC_URL pointant la stack :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test styling-screenshot.spec.ts
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const MARKDOWN = [
  '# Document de style',
  '',
  'Sous-titre **important** et *italique*, ~~barré~~, un [lien](https://example.org)',
  'et du `code inline` dans une phrase.',
  '',
  '## Liste à puces',
  '',
  '- premier élément',
  '- second avec **gras**',
  '  - imbriqué',
  '',
  '## Liste numérotée',
  '',
  '1. un',
  '2. deux',
  '',
  '> Une citation sobre pour tester le filet de citation.',
  '',
  '```js',
  'function bonjour(name) {',
  '  return `Salut ${name} !`;',
  '}',
  '```',
  '',
  '| Colonne A | Colonne B |',
  '|----------|----------|',
  '| valeur 1 | valeur 2 |',
  '',
  '::: {.info}',
  'Encadré information : le rendu HTML utilise le nouveau CSS.',
  ':::',
  '',
  '::: {.tip}',
  'Encadré astuce.',
  ':::',
  '',
  '---',
  '',
  'Fin du document.',
  '',
].join('\n');

test('capture du rendu Notion (éditeur + aperçu rapide)', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Capture ${stamp}`);
  await page.fill('#register-email', `style-${stamp}@example.test`);
  await page.fill('#register-password', 'capture-style-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
  // projet vide → « Sans titre » créé dans le projet puis ouvert).
  // D18 : compte neuf → session vierge, on crée le premier projet.
  await ensureFirstProject(page);
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

  // c) Collage d'un markdown riche (presse-papier, comme l'e2e Phase 3).
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((md) => navigator.clipboard.writeText(md), MARKDOWN);
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+v');

  // d) L'aperçu rapide (iframe worker) rend le document entier.
  const iframe = page.frameLocator('[data-testid="quick-iframe"]');
  await expect(iframe.locator('body')).toContainText('Document de style', { timeout: 60_000 });
  await expect(iframe.locator('.admonition.info')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(750); // stabilisation (debounce/rendu finaux)

  // Capture 1 : haut de page — hiérarchie de titres, emphase, listes, citation.
  await page.screenshot({ path: 'test-results/styling-1-haut.png' });

  // Capture 2 : bas de page — bloc de code (panneau), tableau, admonitions.
  await page.locator('.nb-editor-host .cm-scroller').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await iframe.locator('html').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'test-results/styling-2-bas.png' });

  await context.close();
});