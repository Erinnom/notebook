/**
 * Hook de rendu (aperçu rapide HTML + aperçu fidèle PDF) — décision D7 :
 * polling REST du statut, pas de push WS.
 *
 * Contraintes du brief :
 * - Aperçu rapide : debounce 250 ms, UNE requête à la fois, l'AbortController
 *   annule la requête/polling précédent dès que le markdown change.
 * - Aperçu fidèle (PDF) : seulement après 2 s d'inactivité d'édition.
 * - Polling : `GET …/renders/{jobId}` — ~200 ms pour le rapide (cible < 300 ms
 *   globale), ~1 s pour le PDF (compilation LaTeX longue), avec plafond.
 * - Dédup par `sourceHash` : SHA-256 du markdown (crypto.subtle, repli FNV-1a
 *   si indisponible — jsdom) ; un hash identique déjà rendu n'est pas re-soumis.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../api/client';
import type { RenderAccepted, RenderRequest, RenderStatus } from '../api/types';

/** Debounce de l'aperçu rapide (brief : 250 ms). */
export const QUICK_DEBOUNCE_MS = 250;
/** Inactivité avant lancer le rendu PDF fidèle (brief : 2 s). */
export const FAITHFUL_DEBOUNCE_MS = 2000;
/** Intervalle de polling — rapide (D7 : "~1 s" est le plancher côté serveur ;
 *  le rapide vise la cible < 300 ms donc on police plus serré). */
export const QUICK_POLL_MS = 200;
/** Intervalle de polling — fidèle (D7 : ~1 s). */
export const FAITHFUL_POLL_MS = 1000;
const QUICK_POLL_MAX = 40; // ~8 s
const FAITHFUL_POLL_MAX = 120; // ~2 min

/** Adaptateur d'appels de rendu : utilisateur (cookie) ou invité (jeton). */
export interface RenderApi {
  start(body: RenderRequest, signal?: AbortSignal): Promise<RenderAccepted>;
  status(jobId: string, signal?: AbortSignal): Promise<RenderStatus>;
  /** URL absolue/relative du résultat HTML (obtenu via `status().resultUrl`). */
  fetchResult(url: string, signal?: AbortSignal): Promise<string>;
}

export type RenderPhase = 'idle' | 'pending' | 'done' | 'error';

export interface RenderState {
  /** HTML autonome de l'aperçu rapide (null tant que non prêt). */
  quickHtml: string | null;
  quickPhase: RenderPhase;
  quickError: string | null;
  /** URL du résultat PDF fidèle (null tant que non prêt). */
  pdfUrl: string | null;
  pdfPhase: RenderPhase;
  pdfError: string | null;
}

const INITIAL_STATE: RenderState = {
  quickHtml: null,
  quickPhase: 'idle',
  quickError: null,
  pdfUrl: null,
  pdfPhase: 'idle',
  pdfError: null,
};

/** SHA-256 hex (crypto.subtle) avec repli FNV-1a 32 bits (jsdom sans subtle). */
export async function sourceHash(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}`;
}

/** Sleep annulable (reject sur abort) — compatible vi.useFakeTimers. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export interface UseRenderOptions {
  /** Markdown courant (source de vérité Yjs). */
  markdown: string;
  /** false = pas de rendu (onglet aperçu inactif, document en erreur…). */
  enabled: boolean;
  /** Pseudo invité tracé dans les métriques (optionnel). */
  pseudo?: string;
  api: RenderApi;
}

/**
 * Pilote les deux rendus. Retourne l'état à afficher + les URLs de résultat.
 *
 * Cycle de vie : chaque déclenchement (debounce écoulé) annule le cycle
 * précédent (AbortController + compteur de génération) ; les setState
 * tardifs d'un cycle mort sont ignorés.
 */
export function useRender(options: UseRenderOptions): RenderState {
  const { markdown, enabled, pseudo, api } = options;
  const [state, setState] = useState<RenderState>(INITIAL_STATE);

  // Références stables pour les callbacks asynchrones. `markdownRef` évite une
  // closure obsolète dans `runPipeline` (mémoïsé avec deps []) : le body envoyé
  // correspond toujours au markdown courant au moment du déclenchement.
  const apiRef = useRef(api);
  apiRef.current = api;
  const pseudoRef = useRef(pseudo);
  pseudoRef.current = pseudo;
  const markdownRef = useRef(markdown);
  markdownRef.current = markdown;

  // Cycle rapide : un seul à la fois.
  const quickController = useRef<AbortController | null>(null);
  const quickGeneration = useRef(0);
  const quickHash = useRef<string | null>(null);
  const quickHasResult = useRef(false);

  // Cycle fidèle : idem.
  const pdfController = useRef<AbortController | null>(null);
  const pdfGeneration = useRef(0);
  const pdfHash = useRef<string | null>(null);
  const pdfHasResult = useRef(false);

  const runPipeline = useCallback(
    async (
      kind: 'quick' | 'pdf',
      generation: number,
      controller: AbortController,
    ): Promise<void> => {
      const { signal } = controller;
      const format = kind === 'quick' ? 'html' : 'pdf';
      const pollMs = kind === 'quick' ? QUICK_POLL_MS : FAITHFUL_POLL_MS;
      const pollMax = kind === 'quick' ? QUICK_POLL_MAX : FAITHFUL_POLL_MAX;
      const setStatePatch = (patch: Partial<RenderState>): void => {
        // Ignore les écritures d'un cycle déjà remplacé.
        if (kind === 'quick' ? quickGeneration.current !== generation : pdfGeneration.current !== generation) {
          return;
        }
        setState((previous) => ({ ...previous, ...patch }));
      };

      setStatePatch({ ...(kind === 'quick' ? { quickPhase: 'pending', quickError: null } : { pdfPhase: 'pending', pdfError: null }) });

      try {
        const body: RenderRequest = { format, markdown: markdownRef.current };
        if (pseudoRef.current) body.pseudo = pseudoRef.current;
        const accepted = await apiRef.current.start(body, signal);
        if (signal.aborted) return;

        let status: RenderStatus | null = null;
        for (let attempt = 0; attempt < pollMax; attempt++) {
          await sleep(pollMs, signal);
          status = await apiRef.current.status(accepted.jobId, signal);
          if (status.status === 'done' || status.status === 'failed' || status.status === 'cancelled') break;
        }

        if (!status || status.status === 'queued' || status.status === 'running') {
          setStatePatch({
            ...(kind === 'quick'
              ? { quickPhase: 'error', quickError: 'Rendu trop long — réessayez.' }
              : { pdfPhase: 'error', pdfError: 'Compilation trop longue — réessayez.' }),
          });
          return;
        }
        if (status.status === 'failed' || status.status === 'cancelled') {
          setStatePatch({
            ...(kind === 'quick'
              ? { quickPhase: 'error', quickError: status.error ?? 'Rendu échoué.' }
              : { pdfPhase: 'error', pdfError: status.error ?? 'Compilation échouée.' }),
          });
          return;
        }

        // done → récupère le résultat (HTML texte ; PDF = URL conservée).
        if (kind === 'quick') {
          if (!status.resultUrl) throw new Error('Résultat sans URL');
          const html = await apiRef.current.fetchResult(status.resultUrl, signal);
          quickHasResult.current = true;
          setStatePatch({ quickHtml: html, quickPhase: 'done', quickError: null });
        } else {
          if (!status.resultUrl) throw new Error('Résultat sans URL');
          pdfHasResult.current = true;
          setStatePatch({ pdfUrl: status.resultUrl, pdfPhase: 'done', pdfError: null });
        }
      } catch (error) {
        if (isAbort(error)) return;
        setStatePatch({
          ...(kind === 'quick'
            ? { quickPhase: 'error', quickError: errorMessage(error) }
            : { pdfPhase: 'error', pdfError: errorMessage(error) }),
        });
      }
    },
    [],
  );

  const startKind = useCallback(
    (kind: 'quick' | 'pdf', hash: string): void => {
      // Dédup : même source déjà rendue avec succès → on garde le résultat.
      if (kind === 'quick') {
        if (hash === quickHash.current && quickHasResult.current) return;
        quickController.current?.abort();
        const controller = new AbortController();
        quickController.current = controller;
        const generation = ++quickGeneration.current;
        quickHash.current = hash;
        void runPipeline(kind, generation, controller);
      } else {
        if (hash === pdfHash.current && pdfHasResult.current) return;
        pdfController.current?.abort();
        const controller = new AbortController();
        pdfController.current = controller;
        const generation = ++pdfGeneration.current;
        pdfHash.current = hash;
        void runPipeline(kind, generation, controller);
      }
    },
    [runPipeline],
  );

  // Déclenchement rapide : debounce 250 ms sur le markdown.
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      void sourceHash(markdown).then((hash) => {
        if (!cancelled) startKind('quick', hash);
      });
    }, QUICK_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [markdown, enabled, startKind]);

  // Déclenchement fidèle : 2 s d'inactivité (le timer repart à chaque frappe).
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      void sourceHash(markdown).then((hash) => {
        if (!cancelled) startKind('pdf', hash);
      });
    }, FAITHFUL_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [markdown, enabled, startKind]);

  // Nettoyage : annule les cycles en vol au démontage.
  useEffect(
    () => () => {
      quickController.current?.abort();
      pdfController.current?.abort();
    },
    [],
  );

  return state;
}