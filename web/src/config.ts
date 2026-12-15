/**
 * Configuration front.
 *
 * Aucune URL en dur : tout est dérivé de `import.meta.env` avec des défauts
 * working pour le dev (proxy Vite → :3000) et la prod (même origine derrière
 * Caddy, le server sert la SPA).
 */

const env = import.meta.env;

/** Base de l'API REST. '' = même origine (les chemins commencent par /api). */
export const apiBaseUrl: string = (env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

/** Nom du cookie CSRF éventuellement lisible côté client (double-submit). */
export const csrfCookieName: string = env.VITE_CSRF_COOKIE_NAME ?? '_csrf';

/**
 * URL WebSocket du canal /collab.
 * Dev : l'origine courante (Vite proxifie /collab → ws://localhost:3000).
 * Prod : même origine (Caddy proxifie l'upgrade vers server:3000).
 * Override explicite : VITE_COLLAB_URL.
 */
export function collabUrl(): string {
  const explicit = env.VITE_COLLAB_URL;
  if (explicit) return explicit;
  if (typeof window === 'undefined') return 'ws://localhost:5173/collab';
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/collab`;
}

/** Chemin de téléchargement du PDF exporté (openapi : GET /api/documents/{id}/export.pdf). */
export function exportPdfPath(documentId: string): string {
  return `${apiBaseUrl}/api/documents/${encodeURIComponent(documentId)}/export.pdf`;
}

/**
 * Résout l'URL de résultat d'un rendu (`RenderStatus.resultUrl`).
 * Le server renvoie un chemin relatif (`/api/...`) — on préfixe la base API
 * si absente. Une URL absolue (cas future Caddy/CDN) passe telle quelle.
 */
export function resolveResultUrl(resultUrl: string): string {
  if (/^https?:\/\//i.test(resultUrl)) return resultUrl;
  return `${apiBaseUrl}${resultUrl.startsWith('/') ? '' : '/'}${resultUrl}`;
}