/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base de l'API REST (défaut : '' = même origine, préfixe /api). */
  readonly VITE_API_BASE_URL?: string;
  /** URL WebSocket /collab explicite (défaut : dérivée de l'origine courante). */
  readonly VITE_COLLAB_URL?: string;
  /** Nom du cookie CSRF lu côté client (défaut : '_csrf'). */
  readonly VITE_CSRF_COOKIE_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}