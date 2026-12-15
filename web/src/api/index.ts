/**
 * Points d'entrée REST typés — un par opération d'`contracts/openapi.yaml`.
 *
 * Conventions :
 * - Utilisateur : cookies de session (gérés par le client bas niveau).
 * - Invité : les fonctions préfixent le jeton dans le chemin (`/api/s/{token}/...`).
 * - Toutes les fonctions acceptent un `signal` optionnel (AbortController).
 */

import { apiBaseUrl } from '../config';
import { apiRequest } from './client';
import type {
  Asset,
  CreateShareRequest,
  Document,
  DocumentList,
  DocumentMeta,
  HealthResponse,
  RenderAccepted,
  RenderRequest,
  RenderStatus,
  Share,
  ShareCreated,
  ShareResolution,
  User,
} from './types';

const enc = encodeURIComponent;

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

export const api = {
  // ------------------------------------------------------------ system
  health(signal?: AbortSignal): Promise<HealthResponse> {
    return apiRequest<HealthResponse>('/api/health', { signal });
  },

  // ------------------------------------------------------------ auth
  register(
    body: { email: string; password: string; pseudo: string },
    signal?: AbortSignal,
  ): Promise<User> {
    return apiRequest<User>('/api/auth/register', { method: 'POST', body, signal });
  },

  login(body: { email: string; password: string }, signal?: AbortSignal): Promise<User> {
    return apiRequest<User>('/api/auth/login', { method: 'POST', body, signal });
  },

  /** Déconnexion : révoque la session courante (204). */
  logout(signal?: AbortSignal): Promise<void> {
    return apiRequest<void>('/api/auth/logout', { method: 'POST', signal });
  },

  /** Utilisateur courant (401 si non authentifié). */
  me(signal?: AbortSignal): Promise<User> {
    return apiRequest<User>('/api/auth/me', { signal });
  },

  // ------------------------------------------------------------ documents
  listDocuments(
    params: { q?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<DocumentList> {
    return apiRequest<DocumentList>(`/api/documents${query(params)}`, { signal });
  },

  createDocument(
    body: { title?: string; markdown?: string } = {},
    signal?: AbortSignal,
  ): Promise<Document> {
    return apiRequest<Document>('/api/documents', { method: 'POST', body, signal });
  },

  getDocument(id: string, signal?: AbortSignal): Promise<Document> {
    return apiRequest<Document>(`/api/documents/${enc(id)}`, { signal });
  },

  updateDocument(id: string, title: string, signal?: AbortSignal): Promise<Document> {
    return apiRequest<Document>(`/api/documents/${enc(id)}`, {
      method: 'PATCH',
      body: { title },
      signal,
    });
  },

  /** Met à la corbeille (204). */
  deleteDocument(id: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/documents/${enc(id)}`, { method: 'DELETE', signal });
  },

  // ------------------------------------------------------------ assets
  uploadAsset(documentId: string, file: File, signal?: AbortSignal): Promise<Asset> {
    const formData = new FormData();
    formData.append('file', file);
    return apiRequest<Asset>(`/api/documents/${enc(documentId)}/assets`, {
      method: 'POST',
      body: formData,
      formData: true,
      signal,
    });
  },

  /** URL directe d'une image (cookie de session ou X-Share-Token pour invités). */
  assetUrl(assetId: string): string {
    return `${apiBaseUrl}/api/assets/${enc(assetId)}`;
  },

  // ------------------------------------------------------------ shares
  listShares(documentId: string, signal?: AbortSignal): Promise<Share[]> {
    return apiRequest<Share[]>(`/api/documents/${enc(documentId)}/shares`, { signal });
  },

  /** Création d'un lien : le jeton en clair n'est retourné que dans cette réponse. */
  createShare(
    documentId: string,
    body: CreateShareRequest,
    signal?: AbortSignal,
  ): Promise<ShareCreated> {
    return apiRequest<ShareCreated>(`/api/documents/${enc(documentId)}/shares`, {
      method: 'POST',
      body,
      signal,
    });
  },

  /** Révocation (204) — coupure immédiate des connexions WS concernées. */
  revokeShare(documentId: string, shareId: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/documents/${enc(documentId)}/shares/${enc(shareId)}`, {
      method: 'DELETE',
      signal,
    });
  },

  // ------------------------------------------------------------ render (utilisateur)
  startRender(documentId: string, body: RenderRequest, signal?: AbortSignal): Promise<RenderAccepted> {
    return apiRequest<RenderAccepted>(`/api/documents/${enc(documentId)}/render`, {
      method: 'POST',
      body,
      signal,
    });
  },

  renderStatus(documentId: string, jobId: string, signal?: AbortSignal): Promise<RenderStatus> {
    return apiRequest<RenderStatus>(
      `/api/documents/${enc(documentId)}/renders/${enc(jobId)}`,
      { signal },
    );
  },

  // ------------------------------------------------------------ guest (jeton de partage)
  /** Résolution publique d'un lien (404 introuvable, 410 expiré/révoqué). */
  resolveShare(token: string, signal?: AbortSignal): Promise<ShareResolution> {
    return apiRequest<ShareResolution>(`/api/s/${enc(token)}`, { signal });
  },

  guestStartRender(token: string, body: RenderRequest, signal?: AbortSignal): Promise<RenderAccepted> {
    return apiRequest<RenderAccepted>(`/api/s/${enc(token)}/render`, {
      method: 'POST',
      body,
      signal,
    });
  },

  guestRenderStatus(token: string, jobId: string, signal?: AbortSignal): Promise<RenderStatus> {
    return apiRequest<RenderStatus>(`/api/s/${enc(token)}/renders/${enc(jobId)}`, { signal });
  },
};

export type { DocumentMeta };