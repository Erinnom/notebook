/**
 * E2E de l'arborescence latérale (« Projet » → documents → images) contre la
 * stack `docker compose up` (Caddy → server → worker → pg → redis).
 *
 * Étapes (mode serial, état partagé — même pattern que les autres specs) :
 *  a) compte + document neuf (viewport 1680×950) → le panneau est OUVERT par
 *     défaut (≥ 1280px, aucun localStorage) ; section Images vide ; section
 *     Documents présente avec le document courant surligné ;
 *  b) upload d'un PNG via le dialogue « Image » existant → l'image apparaît
 *     dans l'arborescence (nom + mémo) → clic sur la ligne → insertion
 *     `![…](asset:…)` AU CURSEUR (compteur d'occurrences +1) ;
 *  b2) renommage de l'image dans l'arborescence (✎ → Entrée) : seul le nom
 *     d'affichage change, les références `asset:<id>` restent valables ;
 *  c) capture 1680×950 (arborescence ouverte + image uploadée) puis bascule :
 *     panneau replié, éditeur + aperçu intacts (deux blocs pleins), et
 *     l'état replié est MÉMORISÉ (rechargement de page → toujours replié) ;
 *  d) suppression du document DEPUIS L'ARBORESCENCE (✕ + confirmation) :
 *     redirection D17 vers un éditeur neuf, plus de bouton « Corbeille »
 *     dans l'en-tête.
 *
 * Lancement (stack sur un port publié) :
 *   PUBLIC_URL=http://localhost:18080 npm test --workspace @notebook/e2e
 */

import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { ensureFirstProject } from './helpers';

const RUN_STAMP = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const EMAIL = `tree-${RUN_STAMP}@example.test`;
const PASSWORD = 'tree-e2e-123';

/** PNG 4×4 rouge (73 octets) — fixture d'upload valide (magic bytes PNG). */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==';
const PNG = Buffer.from(PNG_BASE64, 'base64');

/** État partagé entre les étapes séquentielles. */
const state: {
  context?: BrowserContext;
  page?: Page;
  docId?: string;
} = {};

/** Compteur d'occurrences du markdown d'insertion dans l'éditeur. */
function makeCountMarker(page: Page, marker: string): () => Promise<number> {
  const editor = page.locator('.nb-editor-host .cm-content').first();
  return async () => {
    const text = await editor.innerText();
    return text.split(marker).length - 1;
  };
}

test.describe('arborescence latérale (documents + images)', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(180_000);

  test('a) document neuf → panneau ouvert par défaut, section Images vide', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
    state.context = context;
    const page = await context.newPage();
    state.page = page;

    await page.goto('/register');
    await page.fill('#register-pseudo', 'Tree E2E');
    await page.fill('#register-email', EMAIL);
    await page.fill('#register-password', PASSWORD);
    await page.getByRole('button', { name: 'Créer le compte' }).click();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

    // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
    // projet vide → « Sans titre » créé dans le projet puis ouvert).
    // D18 : compte neuf → session vierge, on crée le premier projet.
    await ensureFirstProject(page);
    await page.locator('[data-testid="project-list"] a').first().click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    state.docId = new URL(page.url()).pathname.split('/').pop()!;
    await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

    // Panneau OUVERT par défaut (viewport 1680 ≥ 1280px, localStorage vierge).
    const sidebar = page.getByTestId('tree-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('toggle-tree')).toHaveAttribute('aria-expanded', 'true');
    await expect(sidebar).toContainText('Projet');

    // Section Documents : le document courant y est listé (surligné).
    const documents = page.getByTestId('tree-documents');
    await expect(documents).toBeVisible();
    const currentDoc = page.getByTestId(`tree-doc-${state.docId}`);
    await expect(currentDoc).toBeVisible({ timeout: 30_000 });
    await expect(currentDoc).toHaveAttribute('aria-current', 'page');

    // Section Images : vide sur un document neuf.
    await expect(page.getByTestId('tree-assets-empty')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('tree-assets-empty')).toHaveText('Aucune image');
  });

  test('b) upload → image dans l\'arborescence → clic = insertion au curseur', async ({}) => {
    const page = state.page!;

    await page.getByTestId('open-image-dialog').click();
    await expect(page.getByTestId('image-dialog')).toBeVisible();
    await page.setInputFiles('[data-testid="image-file-input"]', {
      name: 'arbre.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect(page.locator('.nb-image-preview img')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="image-dialog"]').getByRole('button', { name: 'Fermer' }).click();
    await expect(page.getByTestId('image-dialog')).toBeHidden();

    // L'image apparaît dans l'arborescence (listing rafraîchi après l'insertion).
    const row = page.locator('[data-testid="tree-assets"] li[data-testid^="tree-asset-"]').first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText('arbre.png');
    await expect(row).toContainText('PNG');

    // L'upload a déjà inséré une fois au curseur ; clic sur la ligne =
    // seconde insertion `![arbre](asset:…)` au curseur.
    const countOccurrences = makeCountMarker(page, '![arbre](asset:');
    await expect.poll(countOccurrences, { timeout: 10_000 }).toBe(1);
    await row.locator('button.nb-tree-img').click();
    await expect.poll(countOccurrences, { timeout: 10_000 }).toBe(2);
  });

  // Renommage/suppression d'images dans l'arborescence (brief utilisateur
  // 2026-12-20) — le renommage ne change que le nom d'AFFICHAGE : les
  // références markdown `asset:<id>` suivent l'identifiant.
  test('b2) renommage d\'image dans l\'arborescence (✎ → champ → Entrée)', async ({}) => {
    const page = state.page!;
    const row = page.locator('[data-testid="tree-assets"] li[data-testid^="tree-asset-"]').first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    const assetId = (await row.getAttribute('data-testid'))!.replace('tree-asset-', '');

    // Actions révélées au survol, puis ✎ Renommer.
    await row.hover();
    await page.getByTestId(`tree-rename-asset-${assetId}`).click();
    const input = page.getByTestId('tree-asset-rename-input');
    await expect(input).toBeVisible();
    await input.fill('arbre-renommee.png');
    await input.press('Enter');

    // Le nom d'affichage change ; le toast confirme.
    await expect(row).toContainText('arbre-renommee.png', { timeout: 15_000 });
    await expect(page.getByText('Image renommée.')).toBeVisible({ timeout: 10_000 });

    // Les références markdown insérées sont inchangées : elles ciblent
    // l'identifiant, pas le nom d'affichage.
    const countOccurrences = makeCountMarker(page, '![arbre](asset:');
    await expect.poll(countOccurrences, { timeout: 5_000 }).toBe(2);
  });

  test('c) capture + bascule : panneau replié, blocs intacts, état mémorisé', async ({}) => {
    const page = state.page!;

    // Capture 1680×950 : arborescence ouverte + image uploadée (validation visuelle).
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'test-results/tree-sidebar-document.png' });

    // Bascule → panneau replié ; les deux blocs redeviennent pleins.
    await page.getByTestId('toggle-tree').click();
    await expect(page.getByTestId('tree-sidebar')).toBeHidden();
    await expect(page.getByTestId('toggle-tree')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.nb-doc-layout--tree')).toHaveCount(0);
    await expect(page.locator('.nb-pane[aria-label="Éditeur Markdown"]')).toBeVisible();
    await expect(page.locator('.nb-pane[aria-label="Aperçu"]')).toBeVisible();
    await expect(page.locator('.nb-editor-host .cm-content').first()).toContainText('![arbre](asset:');

    // L'état replié est mémorisé (localStorage) : rechargement → toujours replié.
    await page.reload();
    await expect(page.getByTestId('toggle-tree')).toHaveAttribute('aria-expanded', 'false', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('tree-sidebar')).toBeHidden();
  });

  // Suppression du document DEPUIS L'ARBORESCENCE (brief utilisateur
  // 2026-12-20 : « plutôt que depuis l'en-tête de l'éditeur »). Le bouton
  // « Corbeille » a quitté l'en-tête ; la confirmation et le DELETE vivent
  // dans TreeSidebar ; la page réagit : document OUVERT supprimé →
  // redirection `/projects/:id` (D17 rouvre le projet — ici vidé → un
  // document neuf est créé et ouvert).
  test('d) suppression du document depuis l\'arborescence → redirection D17', async ({}) => {
    const page = state.page!;
    const oldDocId = state.docId!;

    // Rouvrir le panneau (replié et mémorisé après le rechargement de c).
    await page.getByTestId('toggle-tree').click();
    await expect(page.getByTestId('tree-sidebar')).toBeVisible({ timeout: 15_000 });

    // ✕ sur la ligne du document courant → confirmation native → DELETE.
    page.once('dialog', (dialog) => dialog.accept());
    const docRow = page.getByTestId(`tree-doc-${oldDocId}`);
    await docRow.hover(); // révèle le bouton d'action.
    await page.getByTestId(`tree-delete-${oldDocId}`).click();
    await expect(page.getByTestId(`tree-doc-${oldDocId}`)).toBeHidden({ timeout: 15_000 });

    // Redirection : D17 rouvre un éditeur (projet vidé → document neuf).
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    expect(page.url()).not.toContain(oldDocId);

    // L'en-tête ne contient PLUS de bouton « Corbeille » (déplacé dans
    // l'arborescence) — l'export PDF reste l'action mise en avant.
    await expect(
      page.getByRole('toolbar', { name: 'Actions du document' }).getByRole('button', { name: /Corbeille/ }),
    ).toHaveCount(0);

    await state.context!.close();
  });
});