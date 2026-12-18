/**
 * Tests du pipeline de rendu (`useRender`) — timers fake, RenderApi stubbé.
 *
 * Couvre les contraintes du brief : debounce 250 ms (rapide) / 2 s (fidèle),
 * annulation du cycle précédent (AbortController), polling jusqu'à done,
 * dédup par sourceHash, propagation des échecs, plafond de polling.
 */

import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RenderAccepted, RenderRequest, RenderStatus } from '../src/api/types';
import {
  FAITHFUL_DEBOUNCE_MS,
  QUICK_DEBOUNCE_MS,
  QUICK_POLL_MS,
  useRender,
  type RenderApi,
} from '../src/preview/useRender';
import { QuickPreview, withCsp } from '../src/preview/QuickPreview';

interface ApiStubs {
  api: RenderApi;
  start: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
  fetchResult: ReturnType<typeof vi.fn>;
}

interface ApiOverrides {
  start?: (body: RenderRequest, signal?: AbortSignal) => Promise<RenderAccepted>;
  status?: (jobId: string, signal?: AbortSignal) => Promise<RenderStatus>;
  fetchResult?: (url: string, signal?: AbortSignal) => Promise<string>;
}

/** Stub d'API de rendu : les spies enregistrent les appels réels. */
function makeApi(overrides: ApiOverrides = {}): ApiStubs {
  const start = vi.fn(
    overrides.start ??
      (async (body: RenderRequest): Promise<RenderAccepted> => ({
        jobId: `job-${body.format}`,
        status: 'queued',
        reused: false,
      })),
  );
  const status = vi.fn(
    overrides.status ??
      (async (jobId: string): Promise<RenderStatus> => ({
        jobId,
        status: 'done',
        resultUrl: `/api/renders/${jobId}/result`,
      })),
  );
  const fetchResult = vi.fn(
    overrides.fetchResult ?? (async (): Promise<string> => '<html>ok</html>'),
  );
  return { api: { start, status, fetchResult }, start, status, fetchResult };
}

/** Avance les timers fake en flushant les microtasks (promesses du pipeline). */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('useRender', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounce 250 ms : une seule requête, avec le markdown le plus récent', async () => {
    const { api, start } = makeApi();
    const { rerender } = renderHook(
      ({ markdown }) => useRender({ markdown, enabled: true, api }),
      { initialProps: { markdown: 'v1' } },
    );
    await advance(100);
    rerender({ markdown: 'v2' });
    await advance(QUICK_DEBOUNCE_MS + 50);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ format: 'html', markdown: 'v2' });
  });

  it('annule le cycle précédent quand le markdown change', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const { api } = makeApi({
      start: async (_body: RenderRequest, signal?: AbortSignal): Promise<RenderAccepted> => {
        signals.push(signal);
        return { jobId: `job-${signals.length}`, status: 'queued', reused: false };
      },
    });
    const { rerender } = renderHook(
      ({ markdown }) => useRender({ markdown, enabled: true, api }),
      { initialProps: { markdown: 'v1' } },
    );
    await advance(QUICK_DEBOUNCE_MS + 10);
    rerender({ markdown: 'v2' });
    await advance(QUICK_DEBOUNCE_MS + 10);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("polle le statut jusqu'à done puis récupère le résultat", async () => {
    let polls = 0;
    const { api, start, status, fetchResult } = makeApi({
      start: async (): Promise<RenderAccepted> => ({
        jobId: 'job-x',
        status: 'queued',
        reused: false,
      }),
      status: async (jobId: string): Promise<RenderStatus> => {
        polls += 1;
        return polls === 1
          ? { jobId, status: 'running' }
          : { jobId, status: 'done', resultUrl: '/api/documents/d1/renders/job-x/result' };
      },
      fetchResult: async (): Promise<string> => '<html><body>rendu</body></html>',
    });
    const { result } = renderHook(
      ({ markdown }) => useRender({ markdown, enabled: true, api }),
      { initialProps: { markdown: '# Titre' } },
    );
    await advance(QUICK_DEBOUNCE_MS + 10);
    await advance(QUICK_POLL_MS + 10);
    await advance(QUICK_POLL_MS + 10);
    expect(start).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(2);
    expect(fetchResult).toHaveBeenCalledWith(
      '/api/documents/d1/renders/job-x/result',
      expect.anything(),
    );
    expect(result.current.quickPhase).toBe('done');
    expect(result.current.quickHtml).toBe('<html><body>rendu</body></html>');
  });

  it('déduplique : même sourceHash déjà rendu avec succès → pas de nouvelle soumission', async () => {
    const { api, start } = makeApi();
    const { rerender } = renderHook(
      ({ markdown, enabled }) => useRender({ markdown, enabled, api }),
      { initialProps: { markdown: 'stable', enabled: true } },
    );
    await advance(QUICK_DEBOUNCE_MS + QUICK_POLL_MS + 20);
    expect(start).toHaveBeenCalledTimes(1);

    // Désactiver puis réactiver le rendu sur la même source ne re-soumet pas.
    rerender({ markdown: 'stable', enabled: false });
    await advance(50);
    rerender({ markdown: 'stable', enabled: true });
    await advance(QUICK_DEBOUNCE_MS + QUICK_POLL_MS + 20);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("aperçu fidèle : PDF seulement après 2 s d'inactivité, polling 1 s", async () => {
    const startedFormats: string[] = [];
    const { api, status } = makeApi({
      start: async (body: RenderRequest): Promise<RenderAccepted> => {
        startedFormats.push(body.format);
        return { jobId: `job-${body.format}`, status: 'queued', reused: false };
      },
    });
    const { result } = renderHook(
      ({ markdown }) => useRender({ markdown, enabled: true, api }),
      { initialProps: { markdown: '# Document fidèle' } },
    );
    await advance(FAITHFUL_DEBOUNCE_MS - 100); // t = 1900 ms
    expect(startedFormats).toEqual(['html']); // le rapide tourne, pas le PDF
    await advance(150); // t = 2050 ms → debounce 2 s écoulé
    expect(startedFormats).toEqual(['html', 'pdf']);
    await advance(1100); // polling PDF (1 s) → done
    const pdfPolls = status.mock.calls.filter((call) => call[0] === 'job-pdf');
    expect(pdfPolls.length).toBeGreaterThanOrEqual(1);
    expect(result.current.pdfPhase).toBe('done');
    expect(result.current.pdfUrl).toBe('/api/renders/job-pdf/result');
  });

  it("propage l'échec de rendu (failed → phase error)", async () => {
    const { api } = makeApi({
      status: async (jobId: string): Promise<RenderStatus> => ({
        jobId,
        status: 'failed',
        error: 'La compilation a échoué.',
      }),
    });
    const { result } = renderHook(
      ({ markdown }) => useRender({ markdown, enabled: true, api }),
      { initialProps: { markdown: 'casse-toi' } },
    );
    await advance(QUICK_DEBOUNCE_MS + 10);
    await advance(QUICK_POLL_MS + 10);
    expect(result.current.quickPhase).toBe('error');
    expect(result.current.quickError).toBe('La compilation a échoué.');
  });

  it('abandonne après le plafond de polling (40 × 200 ms)', async () => {
    const { api, status } = makeApi({
      status: async (jobId: string): Promise<RenderStatus> => ({ jobId, status: 'running' }),
    });
    const { result } = renderHook(
      ({ markdown }) => useRender({ markdown, enabled: true, api }),
      { initialProps: { markdown: 'patiente' } },
    );
    await advance(QUICK_DEBOUNCE_MS + 10);
    await advance(QUICK_POLL_MS * 40 + 100);
    const quickPolls = status.mock.calls.filter((call) => call[0] === 'job-html');
    expect(quickPolls).toHaveLength(40);
    expect(result.current.quickPhase).toBe('error');
    expect(result.current.quickError).toBe('Rendu trop long — réessayez.');
  });
});
/* ------------------------------------------------------------------ */
/* withCsp : CSP + thème du « bureau » (aperçu rapide ≡ page PDF)     */
/* ------------------------------------------------------------------ */

describe('withCsp (QuickPreview)', () => {
  it('injecte la meta CSP dans un document complet', () => {
    const out = withCsp('<html><head><title>t</title></head><body>x</body></html>');
    expect(out).toContain('http-equiv="Content-Security-Policy"');
    expect(out).toContain("default-src 'none'");
  });

  it('enveloppe un fragment sans <head> dans un squelette minimal', () => {
    const out = withCsp('<p>fragment</p>');
    expect(out).toMatch(/^<!doctype html>/);
    expect(out).toContain('http-equiv="Content-Security-Policy"');
    expect(out).toContain('<p>fragment</p>');
  });

  it('le thème ne pilote que le bureau (--nb-desk), jamais la feuille', () => {
    const light = withCsp('<html><head></head><body>x</body></html>', 'light');
    const dark = withCsp('<html><head></head><body>x</body></html>', 'dark');
    expect(light).toContain('--nb-desk:oklch(92% 0.005 262)');
    expect(dark).toContain('--nb-desk:oklch(13% 0.008 260)');
    // Par défaut (compatibilité) : thème clair.
    expect(withCsp('<html><head></head><body>x</body></html>')).toBe(light);
  });
});

/* ------------------------------------------------------------------ */
/* QuickPreview : sandbox (position de lecture restaurée après srcDoc) */
/* ------------------------------------------------------------------ */

describe('QuickPreview (iframe sandboxée)', () => {
  it('allow-same-origin (lecture du scroll) mais JAMAIS allow-scripts', () => {
    const { container } = render(
      <QuickPreview html="<html><head></head><body>x</body></html>" phase="done" error={null} />,
    );
    const iframe = container.querySelector(
      '[data-testid="quick-iframe"]',
    ) as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-forms');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-top-navigation');
  });
});
