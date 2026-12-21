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
 */

import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

import { errorMessage } from '../api/client';
import type { RenderPhase } from './useRender';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Échelle de rendu : s'adapte à la largeur du conteneur, bornée. */
function computeScale(containerWidth: number, pageWidth: number): number {
  if (!containerWidth || !pageWidth) return 1;
  return Math.max(0.5, Math.min(2, containerWidth / pageWidth));
}

export interface FaithfulPreviewProps {
  /** URL du résultat PDF (`RenderStatus.resultUrl`), null tant que non prêt. */
  pdfUrl: string | null;
  phase: RenderPhase;
  error: string | null;
}

export function FaithfulPreview({ pdfUrl, phase, error }: FaithfulPreviewProps) {
  // Conteneur IMPÉRATIF (canvases ajoutés à la main) : React ne gère jamais
  // ses enfants — sinon replaceChildren() entrerait en conflit avec le virtual DOM.
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [loading, setLoading] = useState(false);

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