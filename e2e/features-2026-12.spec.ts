/**
 * E2E des fonctionnalités 2026-12-16 (frontmatter, thèmes PDF, images) contre
 * la stack `docker compose up` (Caddy → server → worker → pg → redis).
 *
 * Étapes (mode serial, état partagé — même pattern que user-journey) :
 *  a) compte + document + contenu saisi ;
 *  b) panneau « En-tête YAML » : title + auteur(s) + toc → appliquer → les
 *     paramètres vivent HORS du texte (l'éditeur ne porte plus `---` ni
 *     `title:`) ; round-trip vérifié en rouvrant le panneau ;
 *  c) le PDF compilé automatiquement reflète le titre (thème default : opérateurs
 *     de couleur ≠ niveaux de gris) ;
 *  d) thème « sobre » sélectionné dans le panneau → nouveau PDF monochrome ;
 *     repli d'un thème INCONNU (clé `theme:` hors registre) : rendu non bloquant ;
 *  e) upload d'un PNG via le dialogue « Image » → insertion `![…](asset:…)` au
 *     curseur → l'aperçu rapide affiche l'image inline (data:, jamais
 *     « [image manquante] ») et le rendu capturé aboutit à done ;
 *  f) image par URL distante (`http://host.containers.internal:…`) → résolue par
 *     le server à l'enqueue (D15) → second image inline. Nécessite
 *     REMOTE_IMAGE_ALLOW_HTTP + REMOTE_IMAGE_ALLOW_PRIVATE activés côté server
 *     (voir .env / .env.example) ; sinon l'étape est SAUTÉE (placeholder
 *     « [image bloquée] ») avec la raison en annotation.
 *  g) captures 1680×950 : page document (frontmatter + aperçu) + aperçu fidèle
 *     du PDF « sobre ».
 *
 * Marqueurs PDF vérifiés SANS dépendance externe (node:zlib) : les flux
 * FlateDecode sont décompressés puis — les titres du PDF (squelette/outline)
 * sont des chaînes UTF-16BE encodées en hexadécimal (`/Title <…>`), et les
 * thèmes se distinguent par leurs opérateurs de couleur (`… rg`) : le thème
 * « sobre » n'émet QUE des couleurs en niveaux de gris (r=g=b), le thème
 * « default » en émet de colorées.
 *
 * Lancement (stack sur un port publié) :
 *   PUBLIC_URL=http://localhost:18080 npm test --workspace @notebook/e2e
 */

import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { ensureFirstProject } from './helpers';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { inflateSync } from 'node:zlib';

const RUN_STAMP = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const EMAIL = `features-${RUN_STAMP}@example.test`;
const PASSWORD = 'features-e2e-123';

/** Titre du frontmatter posé via le panneau (étapes b/c/d). */
const FM_TITLE = 'Sonde YAML 2026-12';
const AUTHOR_1 = 'Alice E2E';
const AUTHOR_2 = 'Bob Le Bougie';

/**
 * Contenu saisi dans l'éditeur avant l'application du frontmatter. Aucune
 * apostrophe : pandoc (smart typography) la convertit en U+2019 dans le HTML
 * rendu — les assertions sur l'aperçu utiliseraient sinon une chaîne divergente.
 */
const BODY_MARKDOWN = [
  '# Rapport de sonde',
  '',
  '## Chapitre un',
  '',
  'Contenu de demonstration du chapitre.',
  '',
  '## Sous-section',
  '',
  'Suite du contenu.',
  '',
].join('\n');

/** PNG 4×4 rouge (73 octets) — fixture d'upload valide (magic bytes PNG). */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==';
const PNG = Buffer.from(PNG_BASE64, 'base64');

/**
 * Hôte joignable depuis le conteneur server : podman expose
 * `host.containers.internal` (→ 169.254.1.2, adresse LIEN-LOCAL donc privée :
 * REMOTE_IMAGE_ALLOW_PRIVATE est requis, idem REMOTE_IMAGE_ALLOW_HTTP pour le
 * schéma http). Sous docker classique cette réservation peut absenter — l'étape
 * f) saute alors proprement (placeholder « [image bloquée] »).
 */
const REMOTE_IMAGE_HOST = 'host.containers.internal';

/** État partagé entre les étapes séquentielles. */
const state: {
  context?: BrowserContext;
  page?: Page;
  docId?: string;
  /** Dernier jobId capturé sur un POST …/render (réponse 202). */
  lastRenderJobId?: string;
  /** PDF du thème default (étape c) — comparaison d'octets à l'étape d. */
  pdfDefault?: Buffer;
} = {};

/* ------------------------------------------------------------------ */
/* Helpers PDF (node:zlib uniquement — aucune dépendance externe)      */
/* ------------------------------------------------------------------ */

/** Concatène les flux FlateDecode décompressés du PDF (best effort). */
function inflatePdfStreams(pdf: Buffer): Buffer {
  const out: Buffer[] = [];
  let i = 0;
  for (;;) {
    const start = pdf.indexOf('stream', i);
    if (start === -1) break;
    let begin = start + 'stream'.length;
    if (pdf[begin] === 0x0d) begin += 1;
    if (pdf[begin] === 0x0a) begin += 1;
    const end = pdf.indexOf('endstream', begin);
    if (end === -1) break;
    try {
      out.push(inflateSync(pdf.subarray(begin, end)));
    } catch {
      // flux non inflate (autre filtre, ou contenu binaire) : ignoré.
    }
    i = end + 'endstream'.length;
  }
  return Buffer.concat(out);
}

/** UTF-16BE → UTF-16LE (Node n'expose pas le BE nativement). */
function beToLe(bytes: Buffer): Buffer {
  const out = Buffer.allocUnsafe(bytes.length);
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out[i] = bytes[i + 1]!;
    out[i + 1] = bytes[i]!;
  }
  return out;
}

/**
 * Titres `/Title` du PDF (métadonnées + squelette/outline) : chaînes UTF-16BE
 * en hexadécimal (`<…>`) ou littéraux `(…)`, dans le PDF brut ET dans les flux
 * décompressés (xdvipdfmx range l'Info dans un flux d'objets compressé).
 */
function pdfTitles(pdf: Buffer): string[] {
  const haystacks = [pdf.toString('latin1'), inflatePdfStreams(pdf).toString('latin1')];
  const titles: string[] = [];
  const pattern = /\/Title\s*(?:<([0-9A-Fa-f]+)>|\(((?:[^)\\]|\\.)*)\))/g;
  for (const text of haystacks) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const hex = match[1];
      const literal = match[2];
      if (hex !== undefined) {
        titles.push(beToLe(Buffer.from(hex, 'hex')).toString('utf16le').replace(/^﻿/, ''));
      } else if (literal !== undefined) {
        titles.push(literal.replace(/\\(.)/g, '$1'));
      }
    }
  }
  return titles;
}

/**
 * Bilan des opérateurs de couleur RGB (`r g b rg`) des flux décompressés :
 * `gray` = r=g=b (noir/blanc/gris), `color` = au moins un canal différent.
 * Le thème « sobre » n'émet que du `gray` ; le thème « default » (palette
 * Glacis) émet aussi du `color`.
 */
function pdfRgbStats(pdf: Buffer): { gray: number; color: number } {
  const text = inflatePdfStreams(pdf).toString('latin1');
  let gray = 0;
  let color = 0;
  const pattern = /([\d.]+)[ \t]+([\d.]+)[ \t]+([\d.]+)[ \t]+rg\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const [, r, g, b] = match;
    if (r === g && g === b) gray += 1;
    else color += 1;
  }
  return { gray, color };
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/* ------------------------------------------------------------------ */
/* Helpers réseau / UI                                                  */
/* ------------------------------------------------------------------ */

/**
 * Attend que `GET …/export.pdf` serve un PDF vérifiant `predicate` (le PDF est
 * compilé AUTOMATIQUEMENT ~2 s après chaque changement de markdown ; le 409
 * « compilation en cours » fait partie de l'attente). Échoue au délai avec la
 * dernière raison vue.
 */
async function pollExportPdf(
  page: Page,
  docId: string,
  predicate: (pdf: Buffer) => { ok: boolean; reason: string },
  timeoutMs = 90_000,
): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'aucune réponse';
  while (Date.now() < deadline) {
    const response = await page.request.get(`/api/documents/${docId}/export.pdf`);
    if (response.ok()) {
      const pdf = await response.body();
      const verdict = predicate(pdf);
      if (verdict.ok) return pdf;
      lastReason = verdict.reason;
    } else {
      lastReason = `export.pdf → ${response.status()}`;
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error(`PDF attendu mais jamais conforme (${lastReason})`);
}

/**
 * Attend qu'un job de rendu ait un statut terminal et renvoie ce statut. Le
 * jobId est celui capturé sur le dernier POST …/render (aperçu rapide ou fidèle
 * déclenché par l'UI).
 */
async function waitForLatestRenderStatus(page: Page, docId: string, timeoutMs = 60_000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const jobId = state.lastRenderJobId;
    if (jobId !== undefined) {
      const status = await page.request.get(`/api/documents/${docId}/renders/${jobId}`);
      if (status.ok()) {
        const body = (await status.json()) as { status: string };
        if (body.status === 'done' || body.status === 'failed' || body.status === 'cancelled') {
          return body.status;
        }
      }
    }
    await page.waitForTimeout(400);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Suite                                                                */
/* ------------------------------------------------------------------ */

test.describe('fonctionnalités 2026-12 (frontmatter, thèmes PDF, images)', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(300_000);

  test('a) compte + document + contenu saisi', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1680, height: 950 } });
    state.context = context;
    const page = await context.newPage();
    state.page = page;

    // Capture du dernier jobId rendu (POST …/render → 202 {jobId}) : sert à
    // vérifier explicitement « le rendu passe » (étapes e/f).
    page.on('response', (response) => {
      const pathname = new URL(response.url()).pathname;
      if (!pathname.endsWith('/render')) return;
      response
        .json()
        .then((body) => {
          const jobId = (body as { jobId?: string }).jobId;
          if (typeof jobId === 'string') state.lastRenderJobId = jobId;
        })
        .catch(() => undefined);
    });

    await page.goto('/register');
    await page.fill('#register-pseudo', 'Features E2E');
    await page.fill('#register-email', EMAIL);
    await page.fill('#register-password', PASSWORD);
    await page.getByRole('button', { name: 'Créer le compte' }).click();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

    // D18 : compte neuf → session vierge, on crée le premier projet.
    await ensureFirstProject(page);
    // « Mes Projets » → clic projet → REDIRECTION directe vers l'éditeur (D17 :
    // projet vide → « Sans titre » créé dans le projet puis ouvert).
    await page.locator('[data-testid="project-list"] a').first().click();
    await expect(page).toHaveURL(/\/doc\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    state.docId = new URL(page.url()).pathname.split('/').pop()!;
    await expect(page.getByTestId('connection-status')).toHaveText('Connecté', { timeout: 30_000 });

    const editor = page.locator('.nb-editor-host .cm-content').first();
    await editor.click();
    await page.keyboard.type(BODY_MARKDOWN, { delay: 5 });
    // L'aperçu rapide (iframe worker) rend le document entier : ancrage fiable.
    await expect(page.frameLocator('[data-testid="quick-iframe"]').locator('body')).toContainText(
      'Contenu de demonstration du chapitre.',
      { timeout: 30_000 },
    );
  });

  test('b) panneau « En-tête YAML » → paramètres hors du texte de l\'éditeur', async () => {
    const page = state.page!;

    await page.getByTestId('open-yaml-panel').click();
    await expect(page.getByTestId('yaml-panel')).toBeVisible();

    await page.fill('#yaml-title', FM_TITLE);
    await page.fill('#yaml-authors', `${AUTHOR_1}\n${AUTHOR_2}`);
    await page.check('#yaml-toc');

    // Capture intermédiaire : le panneau rempli (objectif validation visuelle).
    await page.screenshot({ path: 'test-results/features-2026-12-yaml-panel.png' });

    await page.getByTestId('yaml-apply').click();

    // Confirmation + non-régression : les paramètres vivent dans la Y.Map
    // `meta`, JAMAIS dans le texte — l'éditeur ne porte ni `title:`, ni
    // `toc:`, ni délimiteur `---` en tête (corps édité à l'étape a).
    await expect(page.locator('.nb-toast')).toContainText('En-tête YAML enregistré.', { timeout: 10_000 });
    const editorText = page.locator('.nb-editor-host .cm-content');
    await expect(editorText).toContainText('Rapport de sonde', { timeout: 10_000 });
    await expect(editorText).not.toContainText('title:');
    await expect(editorText).not.toContainText(`- ${AUTHOR_1}`);
    await expect(editorText).not.toContainText('toc: true');
    // Pas de bloc `---` en tête (le corps saisi à l'étape a n'en porte pas).
    await expect(editorText).not.toContainText(/^---/);

    // Round-trip : rouvrir le panneau reflète les valeurs enregistrées
    // (relues depuis la Y.Map, pas depuis le texte).
    await page.getByTestId('open-yaml-panel').click();
    await expect(page.locator('#yaml-title')).toHaveValue(FM_TITLE);
    await expect(page.locator('#yaml-toc')).toBeChecked();
    await expect(page.locator('#yaml-authors')).toHaveValue(`${AUTHOR_1}\n${AUTHOR_2}`);
    await page.getByRole('button', { name: 'Fermer le panneau' }).click();
    await expect(page.getByTestId('yaml-panel')).toBeHidden();
  });

  test('c) le PDF reflète le titre (thème default)', async () => {
    const page = state.page!;
    // Rendu PDF MANUEL (exigence utilisateur 2026-12-21) : le bouton
    // « Relancer le rendu PDF » est le seul déclencheur. Il envoie le
    // markdown COMPOSÉ (frontmatter + corps) : le titre posé à l'étape b)
    // arrive donc dans les métadonnées du PDF.
    await page.getByRole('button', { name: 'Aperçu fidèle' }).click();
    await page.getByTestId('pdf-reload').click();
    const pdf = await pollExportPdf(page, state.docId!, (buffer) => {
      if (buffer.subarray(0, 5).toString() !== '%PDF-') return { ok: false, reason: 'pas un PDF' };
      const titles = pdfTitles(buffer);
      return titles.includes(FM_TITLE)
        ? { ok: true, reason: '' }
        : { ok: false, reason: `titre absent des /Title (${JSON.stringify(titles)})` };
    });
    state.pdfDefault = pdf;
    // Le thème default émet des opérateurs de couleur colorés (contrastera avec
    // le thème sobre de l'étape d).
    const stats = pdfRgbStats(pdf);
    expect(stats.color, 'thème default : opérateurs de couleur colorés présents').toBeGreaterThan(0);
    console.log(JSON.stringify({ pdfDefaultBytes: pdf.byteLength, ...stats }));
  });

  test('d) thème « sobre » → PDF monochrome ; repli thème inconnu', async () => {
    const page = state.page!;

    // Sélection du thème dans le panneau (champ « Thème » du groupe Apparence).
    await page.getByTestId('open-yaml-panel').click();
    await page.selectOption('#yaml-theme', 'sobre');
    await page.getByTestId('yaml-apply').click();
    // Le thème vit dans la Y.Map `meta` (hors du texte) : on vérifie le
    // round-trip en rouvrant le panneau, pas l'éditeur.
    await page.getByTestId('open-yaml-panel').click();
    await expect(page.locator('#yaml-theme')).toHaveValue('sobre');
    await expect(page.locator('.nb-editor-host .cm-content')).not.toContainText('theme:');
    await page.getByRole('button', { name: 'Fermer le panneau' }).click();

    // Rendu PDF MANUEL : relance explicite après le changement de thème —
    // attendu monochrome (r=g=b partout), différent octet à octet du PDF
    // default, et titré.
    await page.getByTestId('pdf-reload').click();
    const previousSha = sha256(state.pdfDefault!);
    const pdf = await pollExportPdf(page, state.docId!, (buffer) => {
      if (buffer.subarray(0, 5).toString() !== '%PDF-') return { ok: false, reason: 'pas un PDF' };
      if (sha256(buffer) === previousSha) return { ok: false, reason: 'PDF inchangé ( recompilation en cours ?)' };
      const stats = pdfRgbStats(buffer);
      if (stats.color !== 0) return { ok: false, reason: `couleurs non neutres : ${JSON.stringify(stats)}` };
      if (stats.gray === 0) return { ok: false, reason: 'aucun opérateur de couleur trouvé' };
      if (!pdfTitles(buffer).includes(FM_TITLE)) return { ok: false, reason: 'titre absent' };
      return { ok: true, reason: '' };
    });
    console.log(JSON.stringify({ pdfSobreBytes: pdf.byteLength }));

    // Repli thème inconnu : clé `theme:` hors registre → thème default, rendu
    // NON bloquant (jamais d'erreur). Document séparé (l'export.pdf du document
    // principal doit rester le PDF « sobre » pour la capture finale).
    const probe = await page.request.get(`/api/documents/${state.docId}`);
    const csrf = probe.headers()['x-csrf-token'];
    const headers = {
      'content-type': 'application/json',
      ...(csrf ? { 'x-csrf-token': csrf } : {}),
    };
    const created = await page.request.post('/api/documents', { headers, data: { title: 'Sonde thème inconnu' } });
    expect(created.status()).toBe(201);
    const otherId = (await created.json()).id as string;

    const markdown = '---\ntheme: theme-inconnu-42\n---\n\n# Repli\n\nContenu de repli.\n';
    const enqueued = await page.request.post(`/api/documents/${otherId}/render`, {
      headers,
      data: { format: 'pdf', markdown },
    });
    expect(enqueued.status()).toBe(202);
    const jobId = (await enqueued.json()).jobId as string;

    let status = '';
    const deadline = Date.now() + 90_000;
    for (;;) {
      const response = await page.request.get(`/api/documents/${otherId}/renders/${jobId}`);
      status = ((await response.json()) as { status: string }).status;
      if (status === 'done' || status === 'failed') break;
      if (Date.now() > deadline) break;
      await page.waitForTimeout(500);
    }
    expect(status, 'thème inconnu : le rendu ne bloque pas').toBe('done');

    const result = await page.request.get(`/api/documents/${otherId}/renders/${jobId}/result`);
    expect(result.ok()).toBeTruthy();
    const resultPdf = await result.body();
    expect(resultPdf.subarray(0, 5).toString()).toBe('%PDF-');
    // Repli sur default → opérateurs colorés (contrairement à sobre).
    expect(pdfRgbStats(resultPdf).color, 'repli thème inconnu → default').toBeGreaterThan(0);
  });

  test('e) upload d\'image → insertion asset: → aperçu inline', async () => {
    const page = state.page!;

    // Les étapes c/d) sont restées sur l'onglet « Aperçu fidèle » ; l'iframe
    // rapide n'existe que sur son onglet — on y revient avant de l'sonder.
    await page.getByRole('button', { name: 'Aperçu rapide' }).click();

    await page.getByTestId('open-image-dialog').click();
    await expect(page.getByTestId('image-dialog')).toBeVisible();

    // Upload du PNG : insertion automatique au curseur + aperçu dans le dialogue.
    await page.setInputFiles('[data-testid="image-file-input"]', {
      name: 'sonde.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect(page.locator('.nb-image-preview img')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="image-dialog"]').getByRole('button', { name: 'Fermer' }).click();
    await expect(page.getByTestId('image-dialog')).toBeHidden();

    // Insertion au curseur dans le markdown.
    await expect(page.locator('.nb-editor-host .cm-content')).toContainText('![sonde](asset:', {
      timeout: 10_000,
    });

    // Aperçu rapide : l'image est inlinée par le worker (data:) — jamais le
    // placeholder « [image manquante] » (assets.lua, manifeste du job).
    const iframe = page.frameLocator('[data-testid="quick-iframe"]');
    await expect(iframe.locator('img[src^="data:image"]')).toBeVisible({ timeout: 30_000 });
    await expect(iframe.locator('body')).not.toContainText('image manquante');

    // Le rendu déclenché (POST …/render capturé) aboutit à done.
    const status = await waitForLatestRenderStatus(page, state.docId!);
    expect(status, 'rendu avec image uploadée').toBe('done');
  });

  test('f) image par URL distante → résolue par le server (D15)', async () => {
    const page = state.page!;

    // Serveur HTTP local côté hôte ; le conteneur server le joint via
    // host.containers.internal (podman). Port éphémère (0).
    const server: Server = createServer((_request, response) => {
      response.setHeader('content-type', 'image/png');
      response.end(PNG);
    });
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
    const { port } = server.address() as AddressInfo;
    const remoteUrl = `http://${REMOTE_IMAGE_HOST}:${port}/image-e2e.png`;

    try {
      await page.getByTestId('open-image-dialog').click();
      await page.fill('#image-url', remoteUrl);
      await page.fill('#image-alt', 'sonde distante');
      await page.getByTestId('image-url-insert').click();
      await expect(page.getByTestId('image-dialog')).toBeHidden();

      // Deux issues possibles au rendu :
      //  - résolue (flags REMOTE_IMAGE_* activés + hôte joignable) → le server
      //    télécharge et réécrit en asset:<id> → seconde image data: inline ;
      //  - sinon → le markdown garde l'URL → placeholder « [image bloquée] »
      //    côté worker (safety.lua) → étape SAUTÉE avec la raison.
      const iframe = page.frameLocator('[data-testid="quick-iframe"]');
      let outcome: 'resolved' | 'blocked' | 'pending' = 'pending';
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        const inlineImages = await iframe.locator('img[src^="data:image"]').count();
        const bodyText = await iframe.locator('body').innerText().catch(() => '');
        if (inlineImages >= 2) {
          outcome = 'resolved';
          break;
        }
        if (bodyText.includes('image bloquée')) {
          outcome = 'blocked';
          break;
        }
        await page.waitForTimeout(500);
      }
      expect(outcome, 'le rendu de l\'image distante aboutit (résolue ou placeholder)').not.toBe('pending');

      if (outcome === 'blocked') {
        test.skip(
          true,
          `image distante non résolue (placeholder « [image bloquée] ») — REMOTE_IMAGE_ALLOW_HTTP / ` +
            `REMOTE_IMAGE_ALLOW_PRIVATE désactivés côté server, ou « ${REMOTE_IMAGE_HOST} » non joignable ` +
            `depuis le conteneur. Activer les deux flags (.env) puis relancer.`,
        );
      }

      // Rendu explicite : le job capturé aboutit à done.
      const status = await waitForLatestRenderStatus(page, state.docId!);
      expect(status, 'rendu avec image distante résolue').toBe('done');
      console.log(JSON.stringify({ remoteImageResolved: remoteUrl }));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('g) captures : page document + aperçu fidèle (PDF sobre)', async () => {
    const page = state.page!;

    // Attendre la fin de compilation du PDF déclenché par l'étape f) (le PDF
    // final doit être le plus récent possible), puis capturer la page document.
    await pollExportPdf(
      page,
      state.docId!,
      (buffer) =>
        buffer.subarray(0, 5).toString() === '%PDF-' && sha256(buffer) !== sha256(state.pdfDefault!)
          ? { ok: true, reason: '' }
          : { ok: false, reason: 'PDF le plus récent pas encore compilé' },
      60_000,
    ).catch(() => undefined); // capture si la recompilation traîne : non bloquant.

    await page.waitForTimeout(500);
    await page.screenshot({ path: 'test-results/features-2026-12-document.png' });

    // Aperçu fidèle : canvas pdfjs du PDF courant (thème sobre). Le rendu
    // étant MANUEL (exigence 2026-12-21), on déclenche le bouton.
    await page.getByRole('button', { name: 'Aperçu fidèle' }).click();
    await page.getByTestId('pdf-reload').click();
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(750); // rendu des pages terminé
    await page.screenshot({ path: 'test-results/features-2026-12-pdf-sobre.png' });

    await state.context!.close();
  });
});