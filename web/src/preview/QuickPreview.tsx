/**
 * Aperçu rapide HTML — iframe sandboxée (brief sécurité + décision D11).
 *
 * - `sandbox=""` : aucune capacité (pas de scripts, pas de formulaires, pas
 *   d'origine même → pas de cookie, pas de top-navigation, pas de pop-under).
 * - CSP injectée dans le `srcDoc` : `default-src 'none'` + styles inline +
 *   images/fonts en `data:` uniquement (le worker inline les images — D11).
 * - Le HTML vient du worker (pandoc) : contenu hostile attendu ; l'iframe est
 *   la seule frontière, jamais de dangerouslySetInnerHTML côté parent.
 */

import { useMemo } from 'react';

import type { RenderPhase } from './useRender';

/** CSP stricte pour le document autonome (D11). */
const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

/**
 * Injecte la meta CSP dans le HTML rendu. Le worker produit un document
 * complet (`<head>` présent) ; le repli enveloppe le fragment dans un squelette
 * minimal pour que la CSP s'applique quand même.
 */
export function withCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${meta}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${meta}</head><body>${html}</body></html>`;
}

export interface QuickPreviewProps {
  html: string | null;
  phase: RenderPhase;
  error: string | null;
}

export function QuickPreview({ html, phase, error }: QuickPreviewProps) {
  const srcDoc = useMemo(() => (html ? withCsp(html) : null), [html]);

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
          className="preview-iframe"
          title="Aperçu rapide du document"
          sandbox=""
          srcDoc={srcDoc}
          data-testid="quick-iframe"
        />
      ) : null}
    </div>
  );
}