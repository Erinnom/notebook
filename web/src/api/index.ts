/**
 * Points d'entrée REST typés — un par opération d'`contracts/openapi.yaml`.
 *
 * Conventions :
 * - Utilisateur : cookies de session (gérés par le client bas niveau).
 * - Invité : les fonctions préfixent le jeton dans le chemin (`/api/s/{token}/...`).
 * - Toutes les fonctions acceptent un `signal` optionnel (AbortController).
 */

import { apiBaseUrl } from '../config';
import { apiRequest, ApiError } from './client';
import type {
  AdminStatus,
  AdminUser,
  Asset,
  CreateShareRequest,
  Document,
  DocumentAsset,
  DocumentList,
  DocumentMeta,
  HealthResponse,
  MemberRole,
  OidcConfig,
  Project,
  ProjectDetail,
  ProjectMember,
  ProjectSummary,
  RenderAccepted,
  RenderRequest,
  RenderStatus,
  Share,
  ShareCreated,
  ShareResolution,
  SharedProjectSummary,
  SpellcheckResponse,
  TransferResult,
  User,
  UserSummary,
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

  /**
   * Recherche d'utilisateurs par pseudo ou email (`q` ≥ 3 caractères,
   * 10 max) — suggestions de l'ajout de membre (2026-12-22).
   */
  searchUsers(q: string, signal?: AbortSignal): Promise<{ items: UserSummary[] }> {
    return apiRequest<{ items: UserSummary[] }>(`/api/users/search${query({ q })}`, { signal });
  },

  /* ------------------------------------------------- SSO OIDC (D25) */
  /** État du SSO (public) — le bouton « Se connecter avec SSO » s'affiche
   *  seulement si `enabled`. */
  oidcConfig(signal?: AbortSignal): Promise<OidcConfig> {
    return apiRequest<OidcConfig>('/api/auth/oidc/config', { signal });
  },

  /** URL de démarrage du flux OIDC (navigation navigateur — le server renvoie
   *  un 302 vers l'IdP). `next` : cible interne après connexion. */
  oidcLoginUrl(next?: string): string {
    const suffix = next ? `?next=${encodeURIComponent(next)}` : '';
    return `${apiBaseUrl}/api/auth/oidc/login${suffix}`;
  },

  /* ------------------------------------------------- administration (D24) */
  /** État de l'instance (public ; `isAdmin` si session). */
  adminStatus(signal?: AbortSignal): Promise<AdminStatus> {
    return apiRequest<AdminStatus>('/api/admin/status', { signal });
  },

  /** Comptes gérés (admin). */
  adminListUsers(signal?: AbortSignal): Promise<AdminUser[]> {
    return apiRequest<AdminUser[]>('/api/admin/users', { signal });
  },

  /** (Ré)initialisation du mot de passe d'un compte (admin, 204). */
  adminResetPassword(userId: string, password: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/admin/users/${enc(userId)}/password`, {
      method: 'POST',
      body: { password },
      signal,
    });
  },

  /** Suppression d'un compte — projets/documents/adihésions en cascade
   *  (admin, 204 ; 409 soi-même / dernier admin). */
  adminDeleteUser(userId: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/admin/users/${enc(userId)}`, { method: 'DELETE', signal });
  },

  /** Bascule de l'inscription (admin). */
  adminUpdateSettings(
    body: { registrationEnabled: boolean },
    signal?: AbortSignal,
  ): Promise<{ registrationEnabled: boolean }> {
    return apiRequest<{ registrationEnabled: boolean }>('/api/admin/settings', {
      method: 'PATCH',
      body,
      signal,
    });
  },

  // ------------------------------------------------------------ projects
  /** Mes projets (décision D16) — tri : modification décroissante (server). */
  listProjects(signal?: AbortSignal): Promise<{ items: ProjectSummary[] }> {
    return apiRequest<{ items: ProjectSummary[] }>('/api/projects', { signal });
  },

  createProject(body: { name: string }, signal?: AbortSignal): Promise<Project> {
    return apiRequest<Project>('/api/projects', { method: 'POST', body, signal });
  },

  renameProject(id: string, name: string, signal?: AbortSignal): Promise<Project> {
    return apiRequest<Project>(`/api/projects/${enc(id)}`, { method: 'PATCH', body: { name }, signal });
  },

  /** Suppression d'un projet (204) — les documents sont réaffectés, jamais
   *  supprimés (server, décision D16). */
  deleteProject(id: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/projects/${enc(id)}`, { method: 'DELETE', signal });
  },

  /* --------------------------------------- partage entre utilisateurs (D26) */
  /** Détail d'un projet ACCESSIBLE (propriétaire ou membre) ; 404 sans accès. */
  getProject(id: string, signal?: AbortSignal): Promise<ProjectDetail> {
    return apiRequest<ProjectDetail>(`/api/projects/${enc(id)}`, { signal });
  },

  /** Projets reçus (« Partagés avec moi »). */
  listSharedProjects(signal?: AbortSignal): Promise<{ items: SharedProjectSummary[] }> {
    return apiRequest<{ items: SharedProjectSummary[] }>('/api/projects/shared', { signal });
  },

  /** Membres du projet (owner|manage requis côté server). */
  listMembers(projectId: string, signal?: AbortSignal): Promise<ProjectMember[]> {
    return apiRequest<ProjectMember[]>(`/api/projects/${enc(projectId)}/members`, { signal });
  },

  /** Ajout d'un membre par email (404 si l'email est inconnu). */
  addMember(
    projectId: string,
    body: { email: string; role: MemberRole },
    signal?: AbortSignal,
  ): Promise<ProjectMember> {
    return apiRequest<ProjectMember>(`/api/projects/${enc(projectId)}/members`, {
      method: 'POST',
      body,
      signal,
    });
  },

  /** Changement de rôle d'un membre. */
  setMemberRole(
    projectId: string,
    userId: string,
    role: MemberRole,
    signal?: AbortSignal,
  ): Promise<ProjectMember> {
    return apiRequest<ProjectMember>(`/api/projects/${enc(projectId)}/members/${enc(userId)}`, {
      method: 'PATCH',
      body: { role },
      signal,
    });
  },

  /** Retrait d'un membre (204). */
  removeMember(projectId: string, userId: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/projects/${enc(projectId)}/members/${enc(userId)}`, {
      method: 'DELETE',
      signal,
    });
  },

  /** Quitter un projet (membre uniquement — 409 pour le propriétaire). */
  leaveProject(projectId: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/projects/${enc(projectId)}/members/me`, { method: 'DELETE', signal });
  },

  /** Cession de propriété à un membre (l'ancien propriétaire devient
   *  « manage »). */
  transferProject(projectId: string, userId: string, signal?: AbortSignal): Promise<TransferResult> {
    return apiRequest<TransferResult>(`/api/projects/${enc(projectId)}/transfer`, {
      method: 'POST',
      body: { userId },
      signal,
    });
  },

  // ------------------------------------------------------------ documents
  listDocuments(
    params: { q?: string; projectId?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<DocumentList> {
    return apiRequest<DocumentList>(`/api/documents${query(params)}`, { signal });
  },

  createDocument(
    body: { title?: string; markdown?: string; projectId?: string } = {},
    signal?: AbortSignal,
  ): Promise<Document> {
    return apiRequest<Document>('/api/documents', { method: 'POST', body, signal });
  },

  getDocument(id: string, signal?: AbortSignal): Promise<Document> {
    return apiRequest<Document>(`/api/documents/${enc(id)}`, { signal });
  },

  /** Renommage (titre) ET/OU déplacement vers un autre projet (D16) — au
   *  moins un champ (le server refuse un corps vide). */
  updateDocument(
    id: string,
    body: { title?: string; projectId?: string },
    signal?: AbortSignal,
  ): Promise<Document> {
    return apiRequest<Document>(`/api/documents/${enc(id)}`, {
      method: 'PATCH',
      body,
      signal,
    });
  },

  /** Met à la corbeille (204). */
  deleteDocument(id: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/documents/${enc(id)}`, { method: 'DELETE', signal });
  },

  // ------------------------------------------------------------ assets
  /**
   * Téléversement d'une image. Invité : `shareToken` (en-tête `x-share-token`)
   * — le server accepte un partage en écriture sur cette route (voir
   * server/src/routes/assets.ts).
   */
  uploadAsset(
    documentId: string,
    file: File,
    opts: { signal?: AbortSignal; shareToken?: string } = {},
  ): Promise<Asset> {
    const formData = new FormData();
    formData.append('file', file);
    return apiRequest<Asset>(`/api/documents/${enc(documentId)}/assets`, {
      method: 'POST',
      body: formData,
      formData: true,
      headers: opts.shareToken ? { 'x-share-token': opts.shareToken } : undefined,
      signal: opts.signal,
    });
  },

  /**
   * Liste les images d'un document (arborescence latérale, openapi
   * `listDocumentAssets`). Invité : `shareToken` (en-tête `x-share-token`) —
   * le server accepte un partage ACTIF en lecture OU écriture sur cette route.
   */
  listDocumentAssets(
    documentId: string,
    opts: { signal?: AbortSignal; shareToken?: string } = {},
  ): Promise<DocumentAsset[]> {
    return apiRequest<DocumentAsset[]>(`/api/documents/${enc(documentId)}/assets`, {
      headers: opts.shareToken ? { 'x-share-token': opts.shareToken } : undefined,
      signal: opts.signal,
    });
  },

  /**
   * Renommage d'une image (openapi `renameAsset`) — seul le nom d'AFFICHAGE
   * change : les références markdown (`asset:<id>`) suivent l'identifiant.
   * Invité : `shareToken` (partage ACTIF en rôle write requis côté server).
   */
  renameAsset(
    documentId: string,
    assetId: string,
    filename: string,
    opts: { signal?: AbortSignal; shareToken?: string } = {},
  ): Promise<DocumentAsset> {
    return apiRequest<DocumentAsset>(
      `/api/documents/${enc(documentId)}/assets/${enc(assetId)}`,
      {
        method: 'PATCH',
        body: { filename },
        headers: opts.shareToken ? { 'x-share-token': opts.shareToken } : undefined,
        signal: opts.signal,
      },
    );
  },

  /**
   * Suppression d'une image (openapi `deleteAsset`, 204) — les références
   * markdown existantes cessent de résoudre (l'aperçu rendra une image
   * cassée). Invité : `shareToken` (rôle write requis).
   */
  deleteAsset(
    documentId: string,
    assetId: string,
    opts: { signal?: AbortSignal; shareToken?: string } = {},
  ): Promise<void> {
    return apiRequest<void>(`/api/documents/${enc(documentId)}/assets/${enc(assetId)}`, {
      method: 'DELETE',
      headers: opts.shareToken ? { 'x-share-token': opts.shareToken } : undefined,
      signal: opts.signal,
    });
  },

  /** URL directe d'une image (cookie de session ou X-Share-Token pour invités). */
  assetUrl(assetId: string): string {
    return `${apiBaseUrl}/api/assets/${enc(assetId)}`;
  },

  /**
   * Télécharge l'image en binaire (aperçu immédiat après upload). Un `<img>`
   * ne peut pas porter d'en-tête : pour un invité on passe par fetch +
   * `x-share-token`, puis `URL.createObjectURL` côté appelant.
   */
  async fetchAssetImage(
    assetId: string,
    opts: { shareToken?: string; signal?: AbortSignal } = {},
  ): Promise<Blob> {
    const response = await fetch(api.assetUrl(assetId), {
      headers: opts.shareToken ? { 'x-share-token': opts.shareToken } : undefined,
      credentials: 'same-origin',
      signal: opts.signal,
    });
    if (!response.ok) throw new ApiError(response.status, 'asset_image', 'Image illisible.');
    return response.blob();
  },

  // ------------------------------------------------------------ shares
  /** Partages du PROJET (décision D17) — tri création décroissant (server). */
  listShares(projectId: string, signal?: AbortSignal): Promise<Share[]> {
    return apiRequest<Share[]>(`/api/projects/${enc(projectId)}/shares`, { signal });
  },

  /** Création d'un lien : le jeton en clair n'est retourné que dans cette réponse. */
  createShare(
    projectId: string,
    body: CreateShareRequest,
    signal?: AbortSignal,
  ): Promise<ShareCreated> {
    return apiRequest<ShareCreated>(`/api/projects/${enc(projectId)}/shares`, {
      method: 'POST',
      body,
      signal,
    });
  },

  /** Révocation (204) — coupure immédiate des connexions WS concernées. */
  revokeShare(projectId: string, shareId: string, signal?: AbortSignal): Promise<void> {
    return apiRequest<void>(`/api/projects/${enc(projectId)}/shares/${enc(shareId)}`, {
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

  /* ------------------------------------------------------- orthographe */

  /** Vérification d'orthographe (proxy LanguageTool, décision D19).
   *  Réponse toujours 200 ; `available: false` = dégradation gracieuse. */
  spellcheck(text: string, language: string, signal?: AbortSignal): Promise<SpellcheckResponse> {
    return apiRequest<SpellcheckResponse>('/api/spellcheck', {
      method: 'POST',
      body: { text, language },
      signal,
    });
  },

  /** Vérification d'orthographe invité (jeton dans le chemin, D17/D19). */
  guestSpellcheck(
    token: string,
    text: string,
    language: string,
    signal?: AbortSignal,
  ): Promise<SpellcheckResponse> {
    return apiRequest<SpellcheckResponse>(`/api/s/${enc(token)}/spellcheck`, {
      method: 'POST',
      body: { text, language },
      signal,
    });
  },
};

export type { DocumentMeta };