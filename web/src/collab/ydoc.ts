/**
 * Document Yjs + Awareness — voir `contracts/websocket-protocol.md` §2.
 *
 * Charge d'awareness publiée par chaque client (contrat front ↔ front) :
 *
 * ```ts
 * awareness.setLocalStateField('user', {
 *   pseudo: string,                                      // 1..64, nettoyé
 *   color: string,                                      // #rrggbb, choisi côté client
 *   selection?: { anchor: number; head: number } | null, // offsets Yjs
 *   focus?: boolean,                                    // focus éditeur
 * })
 * ```
 *
 * Le server ESTAMPE `pseudo`/`color` via `beforeHandleAwareness` (contexte
 * d'authentification) : le client ne peut pas usurper l'identité d'un pair.
 *
 * NOTE CONTRAT : la clé du `Y.Text` n'est pas spécifiée dans
 * `contracts/data-model.md`. Convention retenue ici : `ydoc.getText('default')`.
 * À figer avec BACKEND en Phase 3 (voir REPORT-phase2.md).
 */

import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';

/** Nom de la clé Y.Text partagée (voir note contrat ci-dessus). */
export const YTEXT_KEY = 'default';

/**
 * Nom de la Y.Map portant les PARAMÈTRES du document (frontmatter YAML,
 * clé interne `yaml` — voir frontmatter.ts) : les paramètres vivent hors du
 * texte de l'éditeur. Le Y.Doc entier étant persisté (`yjs_state`, D3), la
 * map est répliquée et sauvegardée sans changement côté server.
 */
export const META_MAP_KEY = 'meta';

/** Payload `user` du contrat d'awareness. */
export interface AwarenessUser {
  pseudo: string;
  color: string;
  selection?: { anchor: number; head: number } | null;
  focus?: boolean;
}

/** Bundle Y.Doc complet qu'un onglet de front instancie par document ouvert. */
export interface CollabDoc {
  ydoc: Y.Doc;
  ytext: Y.Text;
  /** Paramètres du document (frontmatter) — hors du texte de l'éditeur. */
  meta: Y.Map<unknown>;
  awareness: Awareness;
  destroy(): void;
}

export function createCollabDoc(): CollabDoc {
  const ydoc = new Y.Doc();
  const ytext = ydoc.getText(YTEXT_KEY);
  const meta = ydoc.getMap(META_MAP_KEY);
  const awareness = new Awareness(ydoc);
  return {
    ydoc,
    ytext,
    meta,
    awareness,
    destroy() {
      awareness.destroy();
      ydoc.destroy();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Couleur par onglet : palette distincte, stable pour la session       */
/* (stockée en sessionStorage — pas de secret, pas de dépendance server) */

const PALETTE = [
  '#d64545', // rouge
  '#e07b1f', // orange
  '#8a6d1f', // ocre
  '#2e7d32', // vert
  '#1f6e8a', // bleu pétrole
  '#3457b2', // bleu
  '#7b3fa0', // violet
  '#b04a7f', // rose
];

const COLOR_STORAGE_KEY = 'nb-collab-color';

function randomIndex(length: number): number {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return values[0]! % length;
}

/** Couleur stable pour l'onglet courant (réutilisée entre documents). */
export function pickTabColor(): string {
  try {
    const stored = sessionStorage.getItem(COLOR_STORAGE_KEY);
    if (stored && PALETTE.includes(stored)) return stored;
    const color = PALETTE[randomIndex(PALETTE.length)]!;
    sessionStorage.setItem(COLOR_STORAGE_KEY, color);
    return color;
  } catch {
    // sessionStorage indisponible (tests, navigation privée) : couleur aléatoire.
    return PALETTE[randomIndex(PALETTE.length)]!;
  }
}

/* ------------------------------------------------------------------ */
/* Publication de la présence locale                                    */

function sanitizePseudo(pseudo: string): string {
  const cleaned = pseudo.replace(/\s+/g, ' ').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'Invité';
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** Initialise l'état `user` local (selon null, focus false). */
export function initLocalUser(awareness: Awareness, pseudo: string, color: string): void {
  const user: AwarenessUser = {
    pseudo: sanitizePseudo(pseudo),
    color: COLOR_PATTERN.test(color) ? color : '#5c6470',
    selection: null,
    focus: false,
  };
  awareness.setLocalStateField('user', user);
}

/**
 * Met à jour la sélection/focus local. `selection` porte des offsets dans le
 * texte Yjs (ancre/tête), conformément au contrat.
 */
export function setLocalPresence(
  awareness: Awareness,
  selection: { anchor: number; head: number } | null,
  focus: boolean,
): void {
  const current = awareness.getLocalState()?.user as Partial<AwarenessUser> | undefined;
  const user: AwarenessUser = {
    pseudo: current?.pseudo ?? 'Invité',
    color: current?.color ?? '#5c6470',
    selection,
    focus,
  };
  awareness.setLocalStateField('user', user);
}

/**
 * Convertit une position du document CodeMirror en offset du texte Yjs via
 * les positions relatives Yjs (robuste aux edits concurrents).
 * `ydoc` peut être null (Y.Text détaché) : on retombe sur la position brute.
 */
export function cmPositionToYjsOffset(ytext: Y.Text, ydoc: Y.Doc | null, position: number): number {
  if (!ydoc) return position;
  const relative = Y.createRelativePositionFromTypeIndex(ytext, position);
  const absolute = Y.createAbsolutePositionFromRelativePosition(relative, ydoc);
  return absolute?.index ?? position;
}