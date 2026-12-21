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
 * - Les clics sur les liens sont interceptés côté parent (handleLoad) :
 *   ancre interne → défilement ; lien externe → nouvel onglet. Sans cela,
 *   un clic naviguerait l'iframe et remplacerait le srcDoc (aperçu « planté »).
 * - Le DOUBLE-CLIC place le curseur dans la source (décision D20) : le mot
 *   sélectionné par le navigateur donne le focus exact, l'unité bloc le
 *   contexte ; `source-map.ts` traduit en offset du document de l'éditeur.
 * - La FEUILLE imite la page PDF (blanche dans les deux thèmes — choix
 *   établi 2026-12-17) ; seul le « bureau » autour suit le thème de l'app.
 *   Une iframe sandboxée ne voit ni le DOM parent ni son thème : la valeur
 *   est injectée en style inline dans le srcDoc (pas de script requis).
 */

import { useMemo, useRef } from 'react';

import { useTheme, type Theme } from '../theme';
import type { RenderPhase } from './useRender';
import { resolveTargetOffset, targetFromElement } from './source-map';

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

/**
 * Interception des clics sur les liens de l'aperçu (bug utilisateur
 * 2026-12-20 : « le lien de la note de bas de page fait planter l'aperçu »).
 * Sans interception, un clic navigue l'IFRAME elle-même vers la cible : le
 * srcDoc est remplacé et l'aperçu « plante ». Le listener vit côté parent
 * (document de l'iframe same-origin ; sans allow-scripts le contenu ne peut
 * rien exécuter lui-même) :
 * - href fragmentaire (`#fn1`, ancre interne) → `preventDefault` +
 *   défilement manuel vers l'ancre. NE PAS laisser le défaut : dans un
 *   srcDoc, l'URL de base est héritée du parent — `#fn1` résout en
 *   `http://hôte/doc/<uuid>#fn1`, une VRAIE navigation qui remplacerait
 *   le srcDoc (l'aperçu « plante » aussi, pas seulement les liens externes) ;
 * - tout autre lien → `preventDefault` + ouverture dans un nouvel onglet
 *   (window.open côté parent, donc non bridé par la sandbox).
 */
export function guardPreviewClick(event: MouseEvent): void {
  // Deuxième clic d'un double-clic (`detail === 2`) : c'est le gestionnaire
  // `dblclick` qui prend le relais (curseur dans la source — D20). Sans cet
  // écart, un double-clic sur un lien ouvrirait DEUX onglets.
  if (event.detail > 1) return;
  // `instanceof Element` échoue INTER-REALME : la cible du clic appartient
  // au document de l'iframe, pas au realm parent. `nodeType === 1`
  // (ELEMENT_NODE) traverse les realms sans ambiguïté.
  const target = event.target as Node | null;
  if (!target || target.nodeType !== 1) return;
  const anchor = (target as Element).closest('a');
  if (!anchor) return;
  const href = anchor.getAttribute('href');
  if (!href) return;
  event.preventDefault();
  if (href.startsWith('#')) {
    // Ancre interne : défilement manuel (le défaut naviguerait hors srcDoc).
    const id = href.slice(1);
    if (!id) return;
    const anchorTarget = anchor.ownerDocument?.getElementById(decodeURIComponent(id));
    if (typeof anchorTarget?.scrollIntoView === 'function') {
      anchorTarget.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return;
  }
  window.open(anchor.href, '_blank', 'noopener');
}

export interface QuickPreviewProps {
  html: string | null;
  phase: RenderPhase;
  error: string | null;
  /** Source Markdown (document de l'éditeur) — mapping double-clic → curseur
   *  (décision D20). */
  source: string;
  /** Double-clic résolu en offset dans la source. */
  onGotoSource?: (offset: number) => void;
}

export function QuickPreview({ html, phase, error, source, onGotoSource }: QuickPreviewProps) {
  const { theme } = useTheme();
  const srcDoc = useMemo(() => (html ? withCsp(html, theme) : null), [html, theme]);

  /* Position de lecture : chaque changement de `html` recharge le srcDoc
     (le scroll retomberait à 0). Un listener `scroll` mémorise la position
     courante ; `onLoad` la restaure dans le nouveau document. Sans
     allow-scripts, le contenu hostile ne peut pas se servir de
     l'origine partagée. */
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const scrollRef = useRef(0);

  /* Double-clic → curseur dans la source (D20) : le gestionnaire vit dans le
     closure de `handleLoad` mais lit des RÉFÉRENCES — la source et le
     callback peuvent changer entre deux chargements du srcDoc. */
  const sourceRef = useRef(source);
  const gotoSourceRef = useRef(onGotoSource);
  sourceRef.current = source;
  gotoSourceRef.current = onGotoSource;

  /* Clics sur les liens (bug utilisateur 2026-12-20 : « le lien de la note
     de bas de page fait planter l'aperçu ») — voir `guardPreviewClick`. */
  const handleLoad = (): void => {
    const win = iframeRef.current?.contentWindow;
    const doc = iframeRef.current?.contentDocument;
    if (win === null || win === undefined || doc === null || doc === undefined) return;
    win.addEventListener(
      'scroll',
      () => {
        scrollRef.current = win.scrollY;
      },
      { passive: true },
    );
    doc.addEventListener('click', guardPreviewClick);
    doc.addEventListener('dblclick', handlePreviewDblClick);
    win.scrollTo(0, scrollRef.current);
  };

  /* Double-clic sur un élément de l'aperçu (exigence utilisateur
     2026-12-21) : le mot sélectionné par le navigateur est le focus le plus
     fidèle ; l'unité bloc fournit le contexte de désambiguïsation. */
  const handlePreviewDblClick = (event: Event): void => {
    const target = event.target as Node | null;
    if (!target || target.nodeType !== 1) return;
    const doc = event.currentTarget as Document;
    const selection = doc.getSelection()?.toString() ?? '';
    const elementTarget = targetFromElement(target as Element, selection);
    if (!elementTarget) return;
    const offset = resolveTargetOffset(sourceRef.current, elementTarget);
    if (offset !== null) gotoSourceRef.current?.(offset);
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