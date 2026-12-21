/**
 * Aperçu fidèle PDF — rendu via pdfjs-dist (6.5.438, épinglé).
 *
 * Choix d'implémentation (voir REPORT-phase2.md) : les pages sont rendues
 * dans des `<canvas>` dans un div (pas d'iframe) — le PDF vient du worker de
 * confiance (même origine, jeton/cookie), et une iframe `sandbox=""` empêcherait
 * le script parent de piloter le viewer. La sécurité hostile passe par le
 * rendu canvas (pas de DOM arbitraire exécutable) + la CSP de la page hôte.
 *
 * Cycle de vie : chaque changement de `pdfUrl` annule le rendu précédent
 * (RenderTask.cancel + document.destroy) ; les pages sont rendues séquentiellement.
 *
 * Double-clic → curseur dans la source (décision D20) : une couche de texte
 * INVISIBLE (spans transparents aux coordonnées des `TextItem`) recouvre
 * chaque page — test de clic + sélection native du mot, sans toucher au
 * rendu canvas. Le mot sélectionné donne le focus exact, la ligne (items de
 * même ligne de base) le contexte ; `source-map.ts` traduit en offset.
 */

import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, Util } from 'pdfjs-dist';
import type { PageViewport, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

import { errorMessage } from '../api/client';
import type { RenderPhase } from './useRender';
import { resolveTargetOffset } from './source-map';

/** Géométrie d'un item de texte (non exporté par la racine de pdfjs-dist). */
type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

GlobalWorkerOptions.workerSrc = workerUrl;

/** Échelle de rendu : s'adapte à la largeur du conteneur, bornée. */
function computeScale(containerWidth: number, pageWidth: number): number {
  if (!containerWidth || !pageWidth) return 1;
  return Math.max(0.5, Math.min(2, containerWidth / pageWidth));
}

/**
 * Couche de texte INVISIBLE au-dessus du canvas (D20) : un `<span>` par
 * `TextItem`, positionné selon sa géométrie — `Util.transform` appliqué au
 * viewport donne l'origine en pixels écran (y depuis le haut, ligne de base)
 * et la boîte vaut `item.width/height × scale` (sonde pdfjs 2026-12-21).
 * Texte transparent = sélection native du mot + test de clic, le rendu
 * canvas reste seul affichage. Les données `data-*` (ligne de base, x,
 * largeur, corps) permettent de reconstruire la ligne au double-clic.
 */
function buildTextLayer(content: TextContent, viewport: PageViewport, pageNumber: number): HTMLElement {
  const layer = document.createElement('div');
  layer.className = 'nb-pdf-textlayer';
  layer.setAttribute('aria-hidden', 'true');
  for (const item of content.items) {
    if (!('str' in item) || !item.str) continue;
    const tx = Util.transform(viewport.transform, item.transform);
    const width = item.width * viewport.scale;
    const height = item.height * viewport.scale;
    if (width <= 0 || height <= 0) continue;
    const fontSize = Math.hypot(tx[0], tx[1]);
    const span = document.createElement('span');
    span.textContent = item.str;
    span.dataset.page = String(pageNumber);
    span.dataset.baseline = tx[5].toFixed(2);
    span.dataset.x = tx[4].toFixed(2);
    span.dataset.width = width.toFixed(2);
    span.dataset.fontSize = fontSize.toFixed(2);
    span.style.left = `${tx[4]}px`;
    span.style.top = `${tx[5] - height}px`;
    span.style.width = `${width}px`;
    span.style.height = `${height}px`;
    span.style.fontSize = `${fontSize}px`;
    span.style.lineHeight = `${height}px`;
    layer.appendChild(span);
  }
  return layer;
}

/** Écart maximal (px) entre deux items d'une même ligne pour qu'aucun espace
 *  ne les sépare : la justification étire les espaces bien au-delà, le
 *  crénage reste sous ~1 px. Au-delà, un espace est réinjecté. */
const LINE_GAP_PX = 1.5;

export interface FaithfulPreviewProps {
  /** URL du résultat PDF (`RenderStatus.resultUrl`), null tant que non prêt. */
  pdfUrl: string | null;
  phase: RenderPhase;
  error: string | null;
  /** Source Markdown (document de l'éditeur) — mapping double-clic → curseur
   *  (décision D20). */
  source: string;
  /** Double-clic résolu en offset dans la source. */
  onGotoSource?: (offset: number) => void;
}

export function FaithfulPreview({ pdfUrl, phase, error, source, onGotoSource }: FaithfulPreviewProps) {
  // Conteneur IMPÉRATIF (canvases ajoutés à la main) : React ne gère jamais
  // ses enfants — sinon replaceChildren() entrerait en conflit avec le virtual DOM.
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [loading, setLoading] = useState(false);

  /* Double-clic → curseur dans la source (D20) : références — la source et le
     callback peuvent changer entre deux rendus du PDF. */
  const sourceRef = useRef(source);
  const gotoSourceRef = useRef(onGotoSource);
  sourceRef.current = source;
  gotoSourceRef.current = onGotoSource;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const onDblClick = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const span = target.closest<HTMLSpanElement>('.nb-pdf-textlayer > span');
      const layer = span?.parentElement;
      if (!span || !layer) return;
      // Le mot sélectionné par le navigateur est le focus le plus fidèle.
      const selection = window.getSelection()?.toString().trim() ?? '';
      // Reconstitution de la LIGNE : items de même ligne de base, en ordre de
      // lecture, un espace réinjecté là où l'écart est significatif (saut de
      // mot) — le contexte de désambiguïsation du mot cliqué.
      const baseline = span.dataset.baseline;
      const sameLine = Array.from(layer.children).filter(
        (child): child is HTMLSpanElement =>
          child instanceof HTMLSpanElement && child.dataset.baseline === baseline,
      );
      sameLine.sort((a, b) => Number(a.dataset.x) - Number(b.dataset.x));
      let line = '';
      let prevEnd: number | null = null;
      let prevFontSize = 10;
      for (const item of sameLine) {
        const text = item.textContent ?? '';
        if (!text.trim()) continue;
        const x = Number(item.dataset.x);
        const end = x + Number(item.dataset.width);
        const gapTolerance = Math.max(LINE_GAP_PX, prevFontSize * 0.12);
        if (prevEnd !== null && x - prevEnd > gapTolerance) line += ' ';
        line += text;
        prevEnd = end;
        prevFontSize = Number(item.dataset.fontSize) || prevFontSize;
      }
      const offset = resolveTargetOffset(sourceRef.current, {
        text: line.trim() || null,
        focus: selection || (span.textContent ?? '').trim() || null,
      });
      if (offset !== null) gotoSourceRef.current?.(offset);
    };
    host.addEventListener('dblclick', onDblClick);
    return () => host.removeEventListener('dblclick', onDblClick);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    setLocalError(null);
    setPageCount(0);
    if (!pdfUrl || !host) {
      setLoading(false);
      return undefined;
    }

    let cancelled = false;
    let task: RenderTask | null = null;
    let pdf: PDFDocumentProxy | null = null;

    setLoading(true);

    const run = async (): Promise<void> => {
      try {
        // withCredentials : cookie de session pour l'utilisateur ; le jeton
        // invité est déjà dans le chemin de l'URL (sans effet de bord).
        pdf = await getDocument({ url: pdfUrl, withCredentials: true }).promise;
        if (cancelled) return;
        setPageCount(pdf.numPages);

        host.replaceChildren();
        const containerWidth = host.clientWidth || 720;

        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
          if (cancelled) return;
          const page = await pdf.getPage(pageNumber);
          if (cancelled) return;
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: computeScale(containerWidth, base.width) });

          const wrapper = document.createElement('div');
          wrapper.className = 'nb-pdf-page';
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', `Page ${pageNumber} sur ${pdf.numPages}`);
          wrapper.appendChild(canvas);
          // Couche de texte invisible (D20) : test de clic + sélection native
          // du mot au double-clic — ajoutée avant le rendu (indépendante).
          const textContent = await page.getTextContent();
          wrapper.appendChild(buildTextLayer(textContent, viewport, pageNumber));
          host.appendChild(wrapper);

          task = page.render({ canvas, viewport });
          await task.promise;
          task = null;
        }
      } catch (loadError) {
        if (!cancelled) setLocalError(errorMessage(loadError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
      task?.cancel();
      // PDFDocumentProxy n'a pas de destroy() : on détruit la loadingTask
      // (termine le worker et libère les resources).
      void pdf?.loadingTask.destroy();
    };
  }, [pdfUrl]);

  const shownError = error ?? localError;

  return (
    <div className="nb-pane-body" data-testid="faithful-preview">
      {loading || phase === 'pending' ? (
        <p className="preview-empty" role="status">
          Compilation du PDF…
        </p>
      ) : null}
      {shownError ? (
        <p className="preview-empty nb-notice nb-notice--error" role="alert">
          {shownError}
        </p>
      ) : null}
      {!pdfUrl && !shownError && phase !== 'pending' ? (
        <p className="preview-empty">
          L'aperçu fidèle se compile à la demande — utilisez « Relancer le rendu PDF ».
        </p>
      ) : null}
      {pageCount > 0 ? (
        <p className="nb-muted" style={{ padding: '0.4rem 0.75rem 0' }}>
          {pageCount} page(s)
        </p>
      ) : null}
      <div ref={hostRef} className="nb-pdf-host" aria-busy={loading ? 'true' : 'false'} />
    </div>
  );
}