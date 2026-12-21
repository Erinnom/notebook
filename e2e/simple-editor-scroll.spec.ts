/**
 * Vérifications du brief 2026-12-16 :
 *  1. SCROLL — la page ne scrolle jamais (header compris) : la coque est
 *     verrouillée sur le viewport et le scroll est interne (zone de contenu,
 *     blocs éditeur/aperçu) ;
 *  2. ÉDITEUR SIMPLE — coloration syntaxique minimale uniquement : titres en
 *     gras simple (une seule classe, pas de tailles H1→H6), pas de panneau de
 *     code pleine largeur, pas de filets citation/hr ;
 *  3. YAML — un document NEUF est prérempli avec les valeurs par défaut du
 *     template PDF (toc, toc-title « Sommaire », numbersections, secnumdepth
 *     3, lang fr, date \today).
 *
 * Lancement :
 *   PUBLIC_URL=http://localhost:18080 npx playwright test simple-editor-scroll.spec.ts
 */

import { expect, test } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const BODY_MARKDOWN = [
  '# Titre simple',
  '',
  'Texte avec **gras** et `code`.',
  '',
  '> Citation sans filet.',
  '',
  '```js',
  'const a = 1;',
  '```',
  '',
].join('\n');

test('scroll verrouillé + éditeur simple + YAML prérempli', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
  const page = await context.newPage();
  const stamp = Date.now().toString(36);

  // a) Inscription + nouveau document.
  await page.goto('/register');
  await page.fill('#register-pseudo', `Simple ${stamp}`);
  await page.fill('#register-email', `simple-${stamp}@example.test`);
  await page.fill('#register-password', 'simple-scroll-123');
  await page.getByRole('button', { name: 'Créer le compte' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

  // b) Le dashboard ne scrolle pas non plus : la page entière tient dans le
  //    viewport, le scroll éventuel est interne (zone de contenu).
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight <= window.innerHeight + 1,
      ),
    )
    .toBe(true);

  // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
  // projet vide → « Sans titre » créé dans le projet puis ouvert).
  // D18 : compte neuf → session vierge, on crée le premier projet.
  await ensureFirstProject(page);
  await page.locator('[data-testid="project-list"] a').first().click();
  await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

  // c) SÉMANCE YAML PAR DÉFAUT : le document neuf a été semé avec les valeurs
  //    effectives du template. Le panneau « En-tête YAML » les affiche.
  await page.getByTestId('open-yaml-panel').click();
  await expect(page.locator('#yaml-toc')).toBeChecked();
  await expect(page.locator('#yaml-toc-title')).toHaveValue('Sommaire');
  await expect(page.locator('#yaml-toc-depth')).toHaveValue('3');
  await expect(page.locator('#yaml-numbersections')).toBeChecked();
  await expect(page.locator('#yaml-secnumdepth')).toHaveValue('3');
  await expect(page.locator('#yaml-lang')).toHaveValue('fr');
  await expect(page.locator('#yaml-date')).toHaveValue('\\today');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="yaml-panel"]')).toBeHidden();

  // d) ÉDITEUR SIMPLE : coloration minimale (titres en gras simple, une seule
  //    classe) et AUCUNE mise en page (pas de tailles graduées, pas de
  //    panneaux de code, pas de filets).
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(BODY_MARKDOWN, { delay: 3 });
  const iframe = page.frameLocator('[data-testid="quick-iframe"]');
  await expect(iframe.locator('body')).toContainText('Texte avec', { timeout: 60_000 });

  await expect(editor.locator('.nb-md-heading').first()).toBeAttached();
  await expect(editor.locator('.nb-md-h1')).toHaveCount(0);
  await expect(editor.locator('.nb-md-fence-line')).toHaveCount(0);
  await expect(editor.locator('.nb-md-quote-line')).toHaveCount(0);
  await expect(editor.locator('.nb-md-hr-line')).toHaveCount(0);

  // e) SCROLL VERROUILLÉ : la page document tient EXACTEMENT dans le
  //    viewport — ni la page ni la coque ne scrollent ; le scroll est interne
  //    aux blocs.
  await page.waitForTimeout(750); // stabilisation (debounce/rendus finaux).
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollHeight <= window.innerHeight + 1,
      ),
    )
    .toBe(true);
  const locked = await page.evaluate(() => {
    const app = document.querySelector('.nb-app') as HTMLElement | null;
    return app ? getComputedStyle(app).overflow === 'hidden' : false;
  });
  expect(locked).toBe(true);

  // f) Capture 1680×950 de la page document (éditeur simple, YAML par défaut).
  await page.screenshot({ path: 'test-results/simple-editor-scroll.png' });

  await context.close();
});