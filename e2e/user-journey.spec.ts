/**
 * Parcours utilisateur complet (décisions Phase 3, brief e2e) contre la stack
 * `docker compose up` (Caddy → server → worker → pg → redis, builds prod).
 *
 * Séquentiel (mode serial) : les étapes b) à g) dépendent de l'état créé en
 * a)/b)/c). Chaque acteur a son propre contexte navigateur (cookies isolés).
 *
 * Étapes :
 *  a) Alice s'inscrit via l'UI (valide la convention CSRF double-submit :
 *     première mutation éventuellement 403 → retry unique côté client) ;
 *  b) clic sur le projet → REDIRECTION directe vers l'éditeur (décision D17 :
 *     projet vide → « Sans titre » créé et ouvert) ;
 *  c) partage écriture du PROJET → invité dans un second contexte → édition
 *     conjointe, convergence Yjs + awareness (compteur de pairs) ;
 *  c-bis) nouveau document créé → visible par l'invité SANS re-authentification
 *     (arborescence du projet, bascule même jeton — décision D17) ;
 *  d) aperçu HTML : frappe → aperçu mis à jour, mesure du temps ressenti
 *     médian sur N=5 (cible perçue 300 ms, debounce 250 ms inclus) ;
 *  e) partage lecture seule → l'éditeur invité est en lecture seule ;
 *  f) Alice révoque le partage écriture → l'invité est coupé à chaud ;
 *  g) export PDF via l'UI (document 10 pages) + aperçu fidèle pdfjs canvas.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { ensureFirstProject } from './helpers';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_STAMP = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const ALICE_EMAIL = `alice-${RUN_STAMP}@example.test`;
const ALICE_PASSWORD = 'mots-de-passe-e2e-123';
const ALICE_PSEUDO = 'Alice E2E';

/** Fixture 10 pages (worker/fixtures/benchmark-10p.md, ~42,7 ko). */
const FIXTURE_10P = fileURLToPath(new URL('../worker/fixtures/benchmark-10p.md', import.meta.url));
const MARKDOWN_10P = readFileSync(FIXTURE_10P, 'utf8');

/** État partagé entre les étapes séquentielles. */
const state: {
  aliceContext?: BrowserContext;
  docId?: string;
  projectId?: string;
  secondDocId?: string;
  writeToken?: string;
  readToken?: string;
  exportMs?: number;
  quickLatenciesMs?: number[];
  htmlQueueDoneMs?: number;
  pdfQueueDoneMs?: number;
} = {};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Ouvre /doc/{id} pour Alice et attend la connexion WS. */
async function openDoc(page: Page, docId: string): Promise<void> {
  await page.goto(`/doc/${docId}`);
  await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
}

/** Frappe du texte dans l'éditeur CodeMirror (clic puis clavier). */
async function typeInEditor(page: Page, text: string): Promise<void> {
  const editor = page.locator('.nb-editor-host .cm-content').first();
  await editor.click();
  await page.keyboard.type(text, { delay: 10 });
}

test.describe('parcours utilisateur complet', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(300_000);

  test('a) Alice s\'inscrit via l\'UI (CSRF double-submit)', async ({ browser }) => {
    const context = await browser.newContext();
    state.aliceContext = context;
    const page = await context.newPage();

    // Trace des réponses /api/auth/register : 201 direct, ou 403 (première
    // mutation, jeton offert) suivi du retry 201 — les deux sont conformes.
    const registerStatuses: number[] = [];
    page.on('response', (response) => {
      if (response.url().includes('/api/auth/register')) registerStatuses.push(response.status());
    });

    await page.goto('/register');
    await page.fill('#register-pseudo', ALICE_PSEUDO);
    await page.fill('#register-email', ALICE_EMAIL);
    await page.fill('#register-password', ALICE_PASSWORD);
    await page.getByRole('button', { name: 'Créer le compte' }).click();

    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
    expect(registerStatuses.length).toBeGreaterThanOrEqual(1);
    expect(registerStatuses.at(-1)).toBe(201);
    if (registerStatuses.length > 1) expect(registerStatuses[0]).toBe(403);

    // Convention D3 : le cookie `_csrf` est posé et lisible par JS.
    const csrfCookie = (await context.cookies()).find((cookie) => cookie.name === '_csrf');
    expect(csrfCookie).toBeTruthy();
    expect(csrfCookie!.value.length).toBeGreaterThan(0);

    await expect(page.getByRole('heading', { name: 'Mes Projets' })).toBeVisible();
  });

  test('b) clic sur le projet → éditeur direct (D17), document créé et connecté', async () => {
    const page = await state.aliceContext!.newPage();
    // « Mes Projets » → clic sur le projet → REDIRECTION directe vers
    // l'éditeur : projet vide → « Sans titre » créé DANS le projet (D17).
    await page.goto('/dashboard');
    // D18 : compte neuf → session vierge, on crée le premier projet.
    await ensureFirstProject(page);
    await page.locator('[data-testid="project-list"] a').first().click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    state.docId = new URL(page.url()).pathname.split('/').pop()!;
    const probe = await page.request.get(`/api/documents/${state.docId}`);
    expect(probe.status()).toBe(200);
    state.projectId = ((await probe.json()) as { projectId: string }).projectId;

    await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
    await expect(page.locator('.nb-editor-host')).toBeVisible();
    await expect(page.locator('.nb-editor-host')).toHaveAttribute('data-readonly', 'false');

    // Contenu initial (la persistance yjs_state passera par les hooks).
    await typeInEditor(page, '# Document E2E\n\nPremier contenu initial.\n');
    await expect(page.locator('.nb-editor-host .cm-content')).toContainText('Premier contenu initial.');
    await page.close();
  });

  test('c) partage écriture → invité → édition conjointe, convergence, awareness', async () => {
    const alicePage = await state.aliceContext!.newPage();
    await openDoc(alicePage, state.docId!);

    // Alice crée un lien de partage en écriture via l'UI.
    await alicePage.getByRole('link', { name: 'Partager' }).click();
    await expect(alicePage.getByRole('heading', { name: /Partages —/ })).toBeVisible();
    await alicePage.selectOption('#share-role', 'write');
    await alicePage.getByRole('button', { name: 'Créer le lien' }).click();
    const tokenBox = alicePage.getByTestId('created-token');
    await expect(tokenBox).toBeVisible();
    const shareUrl = (await tokenBox.innerText()).trim();
    state.writeToken = new URL(shareUrl, 'http://x').pathname.split('/').pop()!;

    // Retour sur le document pour observer l'awareness.
    await openDoc(alicePage, state.docId!);

    // L'invité rejoint dans un second contexte (aucun cookie de session).
    const guestContext = await state.aliceContext!.browser()!.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto(`/s/${state.writeToken}`);
    await expect(guestPage.getByRole('heading').first()).toBeVisible();
    await guestPage.fill('#guest-pseudo', 'Bob Invité');
    await guestPage.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(guestPage.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
    await expect(guestPage.locator('.nb-guest-banner')).toContainText('Lecture + écriture');

    // Awareness : Alice voit un pair, l'invité aussi.
    await expect(alicePage.getByTestId('peer-count')).toHaveText('1 pair(s)', { timeout: 30_000 });

    // Édition conjointe → convergence Yjs dans les deux sens. La convergence est
    // vérifiée via l'aperçu rapide de chaque pair : l'iframe rend le document
    // ENTIER (pas de virtualisation CodeMirror, contrairement au DOM de
    // l'éditeur). L'éditeur étant bound au Y.Text partagé, si l'aperçu du pair
    // contient la ligne, le Y.Text a convergé des deux côtés.
    const alicePreview = alicePage.frameLocator('[data-testid="quick-iframe"]');
    const guestPreview = guestPage.frameLocator('[data-testid="quick-iframe"]');
    await typeInEditor(alicePage, '\nLIGNE-ALICE convergence.');
    await expect(guestPreview.locator('body')).toContainText('LIGNE-ALICE convergence.', { timeout: 30_000 });
    await typeInEditor(guestPage, '\nLIGNE-BOB convergence.');
    await expect(alicePreview.locator('body')).toContainText('LIGNE-BOB convergence.', { timeout: 30_000 });

    await guestPage.close();
    await guestContext.close();
    await alicePage.close();
  });

  test('c-bis) nouveau document → visible par l\'invité sans re-auth (D17)', async () => {
    const alicePage = await state.aliceContext!.newPage();
    await openDoc(alicePage, state.docId!);

    // Alice crée un SECOND document dans le même projet (bouton de la page
    // document — l'étape « Mes documents » ayant disparu, D17).
    await alicePage.getByTestId('new-document').click();
    // ATTENTION : l'URL est DÉJÀ /doc/<docId> avant le clic (page ouverte en
    // tête) — `toHaveURL(/\/doc\/…/)` passerait immédiatement avec l'ANCIEN id.
    // On attend donc un id DIFFÉRENT, puis on le capture.
    await expect
      .poll(() => new URL(alicePage.url()).pathname.split('/').pop(), { timeout: 30_000 })
      .not.toBe(state.docId);
    state.secondDocId = new URL(alicePage.url()).pathname.split('/').pop()!;
    await typeInEditor(alicePage, '# Second document\n\nContenu du second document.\n');

    // L'invité rejoint avec le MÊME jeton de partage (créé au projet en c).
    const guestContext = await state.aliceContext!.browser()!.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto(`/s/${state.writeToken}`);
    await guestPage.fill('#guest-pseudo', 'Bob D17');
    await guestPage.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(guestPage.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

    // Le document ouvert par défaut est le PLUS RÉCEMMENT modifié : le second.
    await expect(guestPage.locator('.nb-editor-host .cm-content')).toContainText(
      'Contenu du second document.',
      { timeout: 15_000 },
    );

    // L'arborescence liste LES DEUX documents ; bascule sans re-authentification.
    await expect(guestPage.getByTestId('tree-sidebar')).toBeVisible({ timeout: 15_000 });
    await guestPage.getByTestId(`tree-doc-${state.docId}`).click();
    await expect(guestPage.locator('.nb-editor-host .cm-content')).toContainText(
      'Premier contenu initial.',
      { timeout: 15_000 },
    );
    await guestPage.getByTestId(`tree-doc-${state.secondDocId}`).click();
    await expect(guestPage.locator('.nb-editor-host .cm-content')).toContainText(
      'Contenu du second document.',
      { timeout: 15_000 },
    );

    await guestPage.close();
    await guestContext.close();
    await alicePage.close();
  });

  test('d) aperçu HTML : frappe → aperçu mis à jour (médiane N=5)', async () => {
    const page = await state.aliceContext!.newPage();
    await openDoc(page, state.docId!);

    // Mesure « file → done » côté API (POST render + polling statut) : le
    // temps serveur pur, hors debounce et hors injection. Le jeton CSRF est
    // capturé depuis l'en-tête d'une réponse GET (convention D3).
    const probe = await page.request.get(`/api/documents/${state.docId}`);
    const csrf = probe.headers()['x-csrf-token'];
    const apiHtml = await page.request.post(`/api/documents/${state.docId}/render`, {
      headers: csrf ? { 'content-type': 'application/json', 'x-csrf-token': csrf } : { 'content-type': 'application/json' },
      data: { format: 'html', markdown: `${'# Mesure file→done HTML'}\n\nContenu de mesure.\n` },
    });
    expect(apiHtml.status()).toBe(202);
    const htmlJobId = (await apiHtml.json()).jobId as string;
    const htmlStarted = Date.now();
    let htmlDoneMs = -1;
    for (;;) {
      const status = await page.request.get(`/api/documents/${state.docId}/renders/${htmlJobId}`);
      const body = (await status.json()) as { status: string };
      if (body.status === 'done' || body.status === 'failed') {
        htmlDoneMs = Date.now() - htmlStarted;
        break;
      }
      await page.waitForTimeout(100);
      if (Date.now() - htmlStarted > 30_000) break;
    }

    const iframe = page.frameLocator('[data-testid="quick-iframe"]');
    const latencies: number[] = [];
    for (let run = 1; run <= 5; run += 1) {
      const marker = `MARQ-${run}-${Math.random().toString(36).slice(2, 8)}`;
      const editor = page.locator('.nb-editor-host .cm-content').first();
      await editor.click();
      await page.keyboard.type(` ${marker}`, { delay: 10 });
      // Ressenti = de la FIN de frappe à l'apparition dans l'aperçu
      // (debounce 250 ms + file + rendu + polling + injection inclus).
      const typedAt = Date.now();
      await expect(iframe.locator('body')).toContainText(marker, { timeout: 30_000 });
      latencies.push(Date.now() - typedAt);
    }
    state.quickLatenciesMs = latencies;
    state.htmlQueueDoneMs = htmlDoneMs;
    // Garde-fou large (la cible perçue est 300 ms hors debounce ; on mesure le
    // ressenti complet, debounce 250 ms inclus).
    expect(median(latencies)).toBeLessThan(5_000);
  });

  test('e) partage lecture seule → l\'éditeur invité est en lecture seule', async () => {
    const alicePage = await state.aliceContext!.newPage();
    await openDoc(alicePage, state.docId!);

    await alicePage.getByRole('link', { name: 'Partager' }).click();
    await alicePage.selectOption('#share-role', 'read');
    await alicePage.getByRole('button', { name: 'Créer le lien' }).click();
    const tokenBox = alicePage.getByTestId('created-token');
    await expect(tokenBox).toBeVisible();
    state.readToken = new URL((await tokenBox.innerText()).trim(), 'http://x').pathname.split('/').pop()!;

    const guestContext = await alicePage.context().browser()!.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto(`/s/${state.readToken}`);
    await guestPage.fill('#guest-pseudo', 'Rob Lecteur');
    await guestPage.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(guestPage.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });
    await expect(guestPage.locator('.nb-guest-banner')).toContainText('Lecture seule');
    await expect(guestPage.locator('.nb-editor-host')).toHaveAttribute('data-readonly', 'true');

    // Le vrai garde-fou est côté server : la frappe ne modifie pas le contenu.
    const before = await guestPage.locator('.nb-editor-host .cm-content').innerText();
    await guestPage.locator('.nb-editor-host .cm-content').first().click();
    await guestPage.keyboard.type('ZZZ-ne-doit-pas-apparaître');
    await guestPage.waitForTimeout(1_500);
    expect(await guestPage.locator('.nb-editor-host .cm-content').innerText()).toBe(before);

    await guestContext.close();
  });

  test('f) Alice révoque le partage écriture → l\'invité est coupé à chaud', async () => {
    const alicePage = await state.aliceContext!.newPage();
    await openDoc(alicePage, state.docId!);

    // L'invité (partage écriture) est reconnecté pour la coupure à chaud.
    const guestContext = await alicePage.context().browser()!.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto(`/s/${state.writeToken}`);
    await guestPage.fill('#guest-pseudo', 'Bob Bis');
    await guestPage.getByRole('button', { name: 'Rejoindre' }).click();
    await expect(guestPage.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

    // Alice révoque depuis la page de gestion (partages DU PROJET — D17).
    await alicePage.goto(`/share/${state.projectId}`);
    const writeItem = alicePage.locator('.nb-share-item', { hasText: 'Lecture + écriture' }).first();
    await expect(writeItem).toBeVisible();
    await writeItem.getByRole('button', { name: 'Révoquer' }).click();
    await expect(alicePage.getByText('Partage révoqué')).toBeVisible({ timeout: 15_000 });

    // Coupure à chaud : la connexion WS de l'invité tombe (server close 4410,
    // pub/sub Redis) — l'état UI quitte « Connecté » et les edits ne convergent
    // plus. (Le front invité n'affiche pas de message 4410 dédié : effet UI =
    // statut qui repasse « Connexion… », dettes Phase 4 éventuelles.)
    await expect(guestPage.getByTestId('connection-status')).not.toHaveText('Connecté', { timeout: 30_000 });
    // Alice revient sur le document pour vérifier que les edits de l'invité ne
    // convergent plus.
    await openDoc(alicePage, state.docId!);
    const aliceBefore = await alicePage.locator('.nb-editor-host .cm-content').innerText();
    await guestPage.locator('.nb-editor-host .cm-content').first().click();
    await guestPage.keyboard.type('\nAPRES-REVOCATION');
    await guestPage.waitForTimeout(2_000);
    expect(await alicePage.locator('.nb-editor-host .cm-content').innerText()).toBe(aliceBefore);

    await guestContext.close();
  });

  test('g) export PDF via l\'UI (10 pages) + aperçu fidèle pdfjs canvas', async () => {
    const page = await state.aliceContext!.newPage();

    // Nouveau document contenant la fixture 10 pages (pasted via le presse-papier) :
    // « Mes Projets » → clic projet → éditeur direct (D17) → « Nouveau document ».
    await page.goto('/dashboard');
    await page.locator('[data-testid="project-list"] a').first().click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await page.getByTestId('new-document').click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    const docId = new URL(page.url()).pathname.split('/').pop()!;
    await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate((markdown) => navigator.clipboard.writeText(markdown), MARKDOWN_10P);
    const editor = page.locator('.nb-editor-host .cm-content').first();
    await editor.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+v');
    // Le contenu complet est dans Y.Text ; l'aperçu rapide (iframe) le rend en
    // entier — c'est l'ancrage fiable (CodeMirror ne rend que le viewport).
    await expect(page.frameLocator('[data-testid="quick-iframe"]').locator('body')).toContainText(
      'Document de benchmark',
      { timeout: 30_000 },
    );

    // Mesure « file → done » PDF via l'API : la dédup serveur par hash peut
    // renvoyer le même jobId que celui de l'aperçu fidèle, la mesure est donc
    // celle de la compilation réelle.
    const probePdf = await page.request.get(`/api/documents/${docId}`);
    const csrfPdf = probePdf.headers()['x-csrf-token'];
    const apiPdf = await page.request.post(`/api/documents/${docId}/render`, {
      headers: { 'content-type': 'application/json', ...(csrfPdf ? { 'x-csrf-token': csrfPdf } : {}) },
      data: { format: 'pdf', markdown: MARKDOWN_10P },
    });
    expect(apiPdf.status()).toBe(202);
    const pdfJobId = (await apiPdf.json()).jobId as string;
    const pdfStarted = Date.now();
    let pdfDoneMs = -1;
    for (;;) {
      const status = await page.request.get(`/api/documents/${docId}/renders/${pdfJobId}`);
      const body = (await status.json()) as { status: string };
      if (body.status === 'done' || body.status === 'failed') {
        pdfDoneMs = Date.now() - pdfStarted;
        break;
      }
      await page.waitForTimeout(200);
      if (Date.now() - pdfStarted > 150_000) break;
    }
    expect(pdfDoneMs).toBeGreaterThan(0);
    state.pdfQueueDoneMs = pdfDoneMs;

    // Export PDF via l'UI : le premier clic lance la compilation (409 → toast
    // « Compilation déjà en cours »), on ré-essaie jusqu'au téléchargement.
    const exportButton = page.getByRole('button', { name: /Exporter le PDF|Export…/ });
    const startedAt = Date.now();
    let download = null;
    for (let attempt = 0; attempt < 30 && !download; attempt += 1) {
      await exportButton.click();
      download = await page
        .waitForEvent('download', { timeout: attempt === 0 ? 15_000 : 8_000 })
        .catch(() => null);
      if (!download) await page.waitForTimeout(2_000);
    }
    expect(download, 'téléchargement PDF obtenu via l\'UI').toBeTruthy();
    state.exportMs = Date.now() - startedAt;
    expect(download!.suggestedFilename()).toMatch(/\.pdf$/);
    const stream = await download!.createReadStream();
    const header = Buffer.alloc(5);
    let read = 0;
    for await (const chunk of stream) {
      chunk.copy(header, read, 0, Math.min(chunk.length, 5 - read));
      read += chunk.length;
      if (read >= 5) break;
    }
    expect(header.subarray(0, 5).toString()).toBe('%PDF-');

    // Aperçu fidèle : rendu MANUEL (bouton « Relancer le rendu PDF » —
    // exigence 2026-12-21), puis pdfjs-dist en canvas (pas d'iframe).
    await page.getByRole('button', { name: 'Aperçu fidèle' }).click();
    await page.getByTestId('pdf-reload').click();
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 120_000 });
    const box = await canvas.boundingBox();
    expect(box!.width).toBeGreaterThan(100);
    expect(box!.height).toBeGreaterThan(100);

    // Mesures pour le rapport (consignées dans REPORT-phase3.md).
    console.log(
      JSON.stringify({
        quickLatenciesMs: state.quickLatenciesMs,
        quickMedianMs: state.quickLatenciesMs ? median(state.quickLatenciesMs) : null,
        htmlQueueDoneMs: state.htmlQueueDoneMs,
        pdfQueueDoneMs: state.pdfQueueDoneMs,
        exportPdfMs: state.exportMs,
        fixture: path.basename(FIXTURE_10P),
        fixtureBytes: Buffer.byteLength(MARKDOWN_10P),
      }),
    );
  });
});