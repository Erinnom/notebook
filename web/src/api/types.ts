/**
 * Types REST — miroir manuel de `contracts/openapi.yaml` (v0.1.0).
 *
 * Choix : types écrits à la main plutôt que générés (openapi-typescript /
 * orval). Motivation : surface small (~15 opérations), besoin d'un contrôle
 * fin sur les erreurs typées (`ApiError`) et le CSRF double-submit, et
 * évite une étape de codegen dans la chaîne de build. Toute modification du
 * contrat impose de retoucher ce fichier (dette assumée, voir REPORT).
 */

/** GET /api/health */
export interface HealthResponse {
  status: string;
  db?: string;
  redis?: string;
  /** État du proxy d'orthographe (informatif — ne dégrade jamais le 200). */
  spellcheck?: string;
}

/** components/schemas/User */
export interface User {
  id: string;
  email: string;
  pseudo: string;
  /** Administrateur de l'instance (décision D24 — premier compte). */
  isAdmin: boolean;
  createdAt?: string;
}

/**
 * Élément de `GET /api/users/search` (typeahead d'ajout de membre —
 * décision utilisateur 2026-12-22) : seuls id/email/pseudo sont exposés.
 */
export interface UserSummary {
  id: string;
  email: string;
  pseudo: string;
}

/** components/schemas/DocumentMeta */
export interface DocumentMeta {
  id: string;
  title: string;
  updatedAt: string;
  ownerPseudo?: string;
}

/** components/schemas/Document (DocumentMeta + champs détaillés) */
export interface Document extends DocumentMeta {
  ownerId?: string;
  /** Projet de rattachement (décision D16) — null pour des données
   *  antérieures à la migration 002 non rattachées. */
  projectId?: string | null;
  /** Rôle EFFECTIF de l'appelant sur ce document (owner implicite ou rôle
   *  membre — D26) : le front calcule le vrai droit d'édition (bug d'accès
   *  2026-12-24 — un membre « write » voyait le document en lecture seule). */
  myRole?: 'owner' | 'read' | 'write' | 'manage' | null;
  shareCount?: number;
  latestPdfJobId?: string | null;
}

/** components/schemas/Project */
export interface Project {
  id: string;
  name: string;
  createdAt?: string;
  updatedAt: string;
}

/** components/schemas/ProjectSummary — listing `GET /api/projects`
 *  (tri : modification décroissante côté server). */
export interface ProjectSummary {
  id: string;
  name: string;
  documentCount: number;
  updatedAt: string;
}

/** Réponse paginée GET /api/documents */
export interface DocumentList {
  items: DocumentMeta[];
  nextCursor?: string;
}

/** components/schemas/Asset */
export interface Asset {
  id: string;
  filename: string;
  mime: string;
  byteSize: number;
  url?: string;
  markdownRef?: string;
}

/** components/schemas/AssetSummary — listing `GET /api/documents/:id/assets`
 *  (arborescence latérale ; tri création croissant côté server). Périmètre
 *  PROJET : images du document ouvert ET de ses documents frères (bug
 *  2026-12-24 — référencer une image d'un autre document). */
export interface DocumentAsset {
  id: string;
  /** Document propriétaire de l'image (diffère du document ouvert pour les
   *  images frères listées). */
  documentId?: string;
  filename: string;
  mime: string;
  byteSize: number;
  createdAt: string;
}

/** Rôle d'un partage (components/schemas/Share.role) */
export type ShareRole = 'read' | 'write';

/** components/schemas/Share — le partage porte le PROJET (décision D17). */
export interface Share {
  id: string;
  projectId: string;
  role: ShareRole;
  expiresAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  lastUsedAt?: string | null;
}

/** POST /api/projects/{id}/shares — le jeton n'est retourné qu'ici. */
export interface ShareCreated extends Share {
  token?: string;
  url?: string;
}

/** Corps de POST /api/projects/{id}/shares */
export interface CreateShareRequest {
  role: ShareRole;
  /** Absent/null = pas d'expiration. ISO 8601. */
  expiresAt?: string | null;
}

/** Format de rendu (components/schemas/RenderRequest.format) */
export type RenderFormat = 'html' | 'pdf';

/** components/schemas/RenderRequest */
export interface RenderRequest {
  format: RenderFormat;
  /** Source markdown courante (telle que détenue par le client/Yjs), ≤ 2 MiB. */
  markdown: string;
  /** Pseudo invité (tracé dans les métriques, optionnel). */
  pseudo?: string;
  /** Invité uniquement : document visé par le rendu — doit appartenir au
   *  projet partagé ; absent → le plus récemment modifié (décision D17). */
  documentId?: string;
}

/** Statuts d'une tâche (components/schemas/RenderStatus.status) */
export type RenderJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** components/schemas/RenderAccepted (réponse 202) */
export interface RenderAccepted {
  jobId: string;
  status: 'queued' | 'running';
  /** true si une tâche identique (même sourceHash) était déjà en file. */
  reused: boolean;
}

/** components/schemas/RenderStatus.timingsMs */
export interface RenderTimings {
  pandoc?: number;
  latex?: number;
  total?: number;
}

/** components/schemas/RenderStatus */
export interface RenderStatus {
  jobId: string;
  status: RenderJobStatus;
  /** "/api/documents/{id}/renders/{jobId}/result" quand done (note contrat : ce chemin n'est pas déclaré dans openapi.yaml — voir REPORT). */
  resultUrl?: string | null;
  error?: string | null;
  timingsMs?: RenderTimings | null;
  pageCount?: number | null;
}

/** GET /api/s/{token} — résolution d'un lien de partage (public).
 *  Le partage porte le PROJET (décision D17) : la résolution liste TOUS les
 *  documents du projet, tri « modification décroissante ». */
export interface ShareResolution {
  projectId: string;
  projectName: string;
  role: ShareRole;
  expiresAt?: string | null;
  documents: Array<{ id: string; title: string; updatedAt: string }>;
}

/** components/schemas/Error — enveloppe de toutes les réponses d'erreur. */
export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/* ---------------------------------------------------------- orthographe */

/** Une correction potentielle signalée par LanguageTool (proxy server, D19). */
export interface SpellcheckMatch {
  from: number;
  to: number;
  severity: 'error' | 'warning';
  message: string;
  /** Suggestions de remplacement (≤ 5). */
  replacements: string[];
}

/** POST /api/spellcheck — réponse TOUJOURS 200 : `available: false` quand
 *  LanguageTool est injoignable (dégradation gracieuse, édition continue). */
export interface SpellcheckResponse {
  available: boolean;
  language: string;
  matches: SpellcheckMatch[];
}

/* --------------------------------------------------------------------- */
/* Administration (D24) + SSO OIDC (D25) + membres de projet (D26).      */
/* --------------------------------------------------------------------- */

/** GET /api/admin/status — état PUBLIC de l'instance ; `isAdmin` renseigné
 *  seulement si une session est présente (null sinon). */
export interface AdminStatus {
  instanceEmpty: boolean;
  registrationEnabled: boolean;
  /** SSO configuré par variables d'environnement (lecture seule côté UI). */
  oidcEnabled: boolean;
  isAdmin: boolean | null;
}

/** GET /api/admin/users — compte géré par l'administrateur. */
export interface AdminUser {
  id: string;
  email: string;
  pseudo: string;
  isAdmin: boolean;
  createdAt: string;
}

/** GET /api/auth/oidc/config — état du SSO (public). */
export interface OidcConfig {
  enabled: boolean;
}

/** Rôle d'adhésion à un projet (D26). Le propriétaire est un rôle IMPLICITE
 *  au-dessus de « manage » (hiérarchie server, ROLE_RANK). */
export type MemberRole = 'read' | 'write' | 'manage';

/** Rôle tel que renvoyé par GET /api/projects/:id (`myRole`). */
export type MyProjectRole = 'owner' | MemberRole;

/** GET /api/projects/:id/members — membre du projet. */
export interface ProjectMember {
  userId: string;
  email: string;
  pseudo: string;
  role: MemberRole;
  createdAt: string;
}

/** GET /api/projects/shared — projet reçu (« Partagés avec moi », D26). */
export interface SharedProjectSummary {
  id: string;
  name: string;
  ownerPseudo: string;
  role: MemberRole;
  documentCount: number;
  updatedAt: string;
}

/** GET /api/projects/:id — détail d'un projet ACCESSIBLE (propriétaire ou
 *  membre — D26) ; 404 sans accès (confidentialité D16). */
export interface ProjectDetail {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  ownerPseudo: string;
  myRole: MyProjectRole;
}

/** POST /api/projects/:id/transfer — cession de propriété (D26). */
export interface TransferResult {
  id: string;
  ownerId: string;
}