/**
 * Setup vitest : nettoyage DOM entre les tests + shims jsdom manquants.
 *
 * - `cleanup()` (@testing-library/react) : démonte les renders entre tests.
 * - `ResizeObserver` : CodeMirror 6 (DOMObserver) en a besoin ; jsdom ne le
 *   fournit pas. Stub no-op suffisant (pas de layout à mesurer en test).
 * - `matchMedia` : utilisé par quelques chemins CM/React ; stub minimal.
 */

import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
});

class ResizeObserverStub {
  observe(): void {
    /* no-op */
  }

  unobserve(): void {
    /* no-op */
  }

  disconnect(): void {
    /* no-op */
  }
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
}

if (typeof window !== 'undefined' && typeof window.matchMedia === 'undefined') {
  vi.stubGlobal(
    'matchMedia',
    ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia,
  );
}

// Déterminisme des tests de rendu : `crypto.subtle.digest` (natif) ne se
// résout pas de manière fiable dans `vi.advanceTimersByTimeAsync` (timers
// fake). On force le repli FNV-1a de `sourceHash` (synchrone, stable) dans
// toute la suite unitaire ; le chemin production (SHA-256) est inchangé.
if (globalThis.crypto && globalThis.crypto.subtle !== undefined) {
  Object.defineProperty(globalThis.crypto, 'subtle', {
    value: undefined,
    configurable: true,
    writable: true,
  });
}