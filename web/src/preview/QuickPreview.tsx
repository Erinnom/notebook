/**
 * Aperçu rapide HTML — iframe sandboxée (brief sécurité + décision D11).
 *
 * - `sandbox="allow-same-origin"` : toujours AUCUN script (pas de
 *   allow-scripts), pas de formulaires, pas de top-navigation — le contenu
 *   hostile ne peut rien exécuter. `allow-same-origin` sert uniquement à
 *   lire la position de lecture (scrollY) pour la restaurer après le
 *   rechargement du srcDoc (sinon l'aperçu saute en haut à chaque frappe).
 * - CSP injectée dans le `srcDoc` : `default-src 'none'` + styles inline +
 *   images/fonts en `data:` uniquement (le worker inline les images — D11).
 * - Le HTML vient du worker (pandoc) : contenu hostile attendu ; l'iframe est
 *   la seule frontière, jamais de dangerouslySetInnerHTML côté parent.
 * - La FEUILLE imite la page PDF (blanche dans les deux thèmes — choix
 *   établi 2026-12-17) ; seul le « bureau » autour suit le thème de l'app.
 *   Une iframe sandboxée ne voit ni le DOM parent ni son thème : la valeur
 *   est injectée en style inline dans le srcDoc (pas de script requis).
 */

import { useMemo, useRef } from 'react';

import { useTheme, type Theme } from '../theme';
import type { RenderPhase } from './useRender';

/** CSP stricte pour le document autonome (D11). */
const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

/** Couleur du « bureau » (autour de la feuille) par thème de l'app —
 *  identiques aux valeurs `light-dark()` de --nb-desk (preview.css). */
const DESK_BY_THEME: Record<Theme, string> = {
  light: 'oklch(92% 0.005 262)',
  dark: 'oklch(13% 0.008 260)',
};

/**
 * Injecte la meta CSP dans le HTML rendu. Le worker produit un document
 * complet (`<head>` présent) ; le repli enveloppe le fragment dans un squelette
 * minimal pour que la CSP s'applique quand même. Le thème ne pilote QUE le
 * bureau (--nb-desk) : la feuille reste blanche, comme le PDF.
 */
export function withCsp(html: string, theme: Theme = 'light'): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
  const desk = `<style>html{--nb-desk:${DESK_BY_THEME[theme]};}</style>`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${meta}${desk}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${meta}${desk}</head><body>${html}</body></html>`;
}

export interface QuickPreviewProps {
  html: string | null;
  phase: RenderPhase;
  error: string | null;
}

export function QuickPreview({ html, phase, error }: QuickPreviewProps) {
  const { theme } = useTheme();
  const srcDoc = useMemo(() => (html ? withCsp(html, theme) : null), [html, theme]);

  /* Position de lecture : chaque changement de `html` recharge le srcDoc
     (le scroll retomberait à 0). Un listener `scroll` mémorise la position
     courante ; `onLoad` la restaure dans le nouveau document. Sans
     allow-scripts, le contenu hostile ne peut pas se servir de
     l'origine partagée. */
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const scrollRef = useRef(0);
  const handleLoad = (): void => {
    const win = iframeRef.current?.contentWindow;
    if (win === null || win === undefined) return;
    win.addEventListener(
      'scroll',
      () => {
        scrollRef.current = win.scrollY;
      },
      { passive: true },
    );
    win.scrollTo(0, scrollRef.current);
  };

  return (
    <div className="nb-pane-body" data-testid="quick-preview">
      {phase === 'pending' && !srcDoc ? (
        <p className="preview-empty" role="status">
          Aperçu en cours…
        </p>
      ) : null}
      {error ? (
        <p className="preview-empty nb-notice nb-notice--error" role="alert">
          {error}
        </p>
      ) : null}
      {srcDoc ? (
        <iframe
          ref={iframeRef}
          className="preview-iframe"
          title="Aperçu rapide du document"
          sandbox="allow-same-origin"
          srcDoc={srcDoc}
          onLoad={handleLoad}
          data-testid="quick-iframe"
        />
      ) : null}
    </div>
  );
}