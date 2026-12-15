/**
 * Provider WebSocket (`contracts/websocket-protocol.md`).
 *
 * - Un « room » par document : `name = <uuid du document>`.
 * - Utilisateur : authentification par cookie de session transmis à l'upgrade
 *   (aucun message d'auth nécessaire — token vide).
 * - Invité : `token` (jeton de partage) envoyé dans le message d'auth du
 *   provider ET en query param `?token=` ; pseudo invité en query param
 *   `?pseudo=` (lu par `onAuthenticate` côté server via requestParameters).
 * - Reconnexion : le provider gère le backoff ; resync complète automatique
 *   après coupure (critère d'acceptation FRONT, testé dans test/e2e-collab).
 */

import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Awareness } from 'y-protocols/awareness';
import type * as Y from 'yjs';

import { collabUrl } from '../config';

export interface CollabProviderOptions {
  /** Identifiant du document (= nom de room Hocuspocus). */
  documentId: string;
  ydoc: Y.Doc;
  awareness: Awareness | null;
  /** Jeton de partage (invités uniquement ; null/absent pour un utilisateur). */
  token?: string | null;
  /** Pseudo invité (query param `pseudo`, lu par onAuthenticate). */
  pseudo?: string;
}

/** Construit l'URL /collab avec les query params convenant à l'authentification. */
export function collabEndpointUrl(options: Pick<CollabProviderOptions, 'token' | 'pseudo'>): string {
  const url = new URL(collabUrl());
  if (options.token) url.searchParams.set('token', options.token);
  if (options.pseudo) url.searchParams.set('pseudo', options.pseudo);
  return url.toString();
}

/**
 * Crée (et attache) le provider Hocuspocus pour le document donné.
 * L'appelant gère le cycle de vie (`provider.destroy()`) et les événements
 * (`onSynced`, `onAuthenticationFailed`, `onStatus`…).
 */
export function createCollabProvider(options: CollabProviderOptions): HocuspocusProvider {
  return new HocuspocusProvider({
    url: collabEndpointUrl(options),
    name: options.documentId,
    document: options.ydoc,
    awareness: options.awareness ?? null,
    // Invité : jeton de partage. Utilisateur : token vide → auth par cookie.
    token: options.token ?? null,
  });
}