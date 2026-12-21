/**
 * Captures 1680×950 de la refonte « paramètres hors du texte » :
 *  1. page document APRÈS application du panneau « En-tête YAML » :
 *     l'éditeur ne porte PLUS le frontmatter (corps seul) ;
 *  2. aperçu rapide (iframe worker, direction « document imprimable » :
 *     serif + tableaux bordés) du markdown COMPOSÉ (frontmatter + corps).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test capture-frontmatter.spec.ts
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const BODY_MARKDOWN = [
  '# Rapport de capture',
  '',
  '## Chapitre un',
  '',
  'Contenu de demonstration.',
  '',
  '| Colonne A | Colonne B |',
  '|----------|----------|',
  '| valeur 1 | valeur 2 |',
  '| valeur 3 | valeur 4 |',
  '',
].join('\n');

test('captures : éditeur sans frontmatter + aperçu imprimé', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription + nouveau document.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Capture FM ${stamp}`);
  await page.fill('#register-email', `fm-${stamp}@example.test`);
  await page.fill('#register-password', 'capture-fm-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
  // projet vide → « Sans titre » créé dans le projet puis ouvert).
  // D18 : compte neuf → session vierge, on crée le premier projet.
  await ensureFirstProject(page);
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

  // b) Corps saisi dans l'éditeur (avec un tableau pour le style imprimé).
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(BODY_MARKDOWN, { delay: 3 });
  const iframe = page.frameLocator('[data-testid="quick-iframe"]');
  await expect(iframe.locator('body')).toContainText('Contenu de demonstration.', { timeout: 60_000 });

  // c) Panneau « En-tête YAML » : titre + application.
  await page.getByTestId('open-yaml-panel').click();
  await page.fill('#yaml-title', 'Capture frontmatter 2026-12');
  await page.getByTestId('yaml-apply').click();
  await expect(page.locator('.nb-toast')).toContainText('En-tête YAML enregistré.', { timeout: 10_000 });

  // d) L'éditeur ne porte PLUS le frontmatter : ni `title:`, ni bloc
  //    `---` en tête (la ligne séparatrice d'un tableau markdown contient
  //    aussi `---` : on ne vérifie que le DÉBUT du texte).
  await expect(editor).toContainText('Rapport de capture');
  await expect(editor).not.toContainText('title:');
  await expect(editor).not.toContainText(/^---/);

  // e) Le rendu COMPOSE le frontmatter : le titre apparaît dans l'aperçu.
  await expect(iframe.locator('body')).toContainText('Capture frontmatter 2026-12', { timeout: 60_000 });
  await page.waitForTimeout(750); // stabilisation (debounce/rendu finaux).

  // Capture 1 : page document — éditeur SANS frontmatter + aperçu en tête.
  await page.screenshot({ path: 'test-results/frontmatter-1-editeur-sans-fm.png' });

  // Capture 2 : bas de l'aperçu rapide — tableau bordé (style « document
  // imprimable » : serif + bordures).
  await iframe.locator('html').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'test-results/frontmatter-2-apercu-imprime.png' });

  await context.close();
});