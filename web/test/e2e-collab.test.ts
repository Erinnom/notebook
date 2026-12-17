/**
 * Test E2E collaboration — serveur réel (skip propre si indisponible).
 *
 * @vitest-environment node
 *
 * Environnement node obligatoire : le WebSocket de Node (undici) crée ses
 * `Event` dans le realm Node, mais l'environnement jsdom remplace les globaux
 * `Event`/`EventTarget` — `dispatchEvent` échoue alors (ERR_INVALID_ARG_TYPE)
 * et la socket ne devient jamais ouverte. Ce fichier n'utilise aucun DOM.
 *
 * Chaîne FRONT réelle : createCollabDoc + createCollabProvider (Hocuspocus)
 * contre le server de dev (API + WS /collab). L'authentification cookie
 * utilisateur est déjà couverte par server/test/collab.test.ts ; ici on valide
 * le parcours invité complet : register → document → partage write → deux
 * clients qui convergent (éditions + awareness estampée par le server).
 *
 * Prérequis : `npm run dev --workspace @notebook/server` (port 3000) avec
 * PostgreSQL + Redis. Sinon : skip (sonde /api/health).
 */

import { describe, expect, it } from 'vitest';

import { createCollabProvider } from '../src/collab/provider';
import { createCollabDoc, initLocalUser } from '../src/collab/ydoc';

const API = 'http://localhost:3000';

async function serverHealthy(): Promise<boolean> {
  try {
    const response = await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

const serverUp = await serverHealthy();

/* ------------------------------------------------- REST (cookies manuels) */

let cookieJar = '';

function captureSetCookies(response: Response): void {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of cookies) {
    const pair = raw.split(';')[0]!.trim();
    const name = pair.slice(0, pair.indexOf('=')).trim();
    const others = cookieJar
      .split('; ')
      .filter((entry) => entry.length > 0 && !entry.startsWith(`${name}=`));
    cookieJar = [...others, pair].join('; ');
  }
}

/**
 * Appel REST avec gestion CSRF double-submit : premier essai sans jeton,
 * puis (403) nouvel essai avec l'en-tête `x-csrf-token` reçu.
 */
async function apiRequest(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  const method = init.method ?? 'GET';
  // Jeton dérivé capturé sur un 403 (l'en-tête vaut plus que le cookie brut).
  let derivedCsrf: string | null = null;

  // Les en-têtes sont reconstruits à chaque envoi : le pot de cookies change
  // entre la première tentative (403) et le retry.
  const send = (): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (cookieJar) headers.Cookie = cookieJar;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && method !== 'HEAD') {
      const token = derivedCsrf ?? cookieJar.match(/(?:^|; )_csrf=([^;]*)/)?.[1];
      if (token) headers['x-csrf-token'] = decodeURIComponent(token);
    }
    return fetch(`${API}${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  };

  let response = await send();
  captureSetCookies(response);
  if (response.status === 403) {
    derivedCsrf = response.headers.get('x-csrf-token');
    if (derivedCsrf) response = await send();
    captureSetCookies(response);
  }
  return response;
}

/* --------------------------------------------------------------- utilitaires */

function waitFor(
  predicate: () => boolean,
  timeoutMs = 10_000,
  label = 'condition',
): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const tick = (): void => {
      if (predicate()) resolve();
      else if (Date.now() - startedAt > timeoutMs) {
        reject(new Error(`E2E : ${label} — délai dépassé (${timeoutMs} ms)`));
      } else setTimeout(tick, 50);
    };
    tick();
  });
}

/* ------------------------------------------------------------------ tests */

describe.skipIf(!serverUp)('collab E2E (serveur réel)', () => {
  it('deux clients converge sur les éditions et voient l\'awareness de l\'autre', async () => {
    const stamp = Date.now();
    const email = `e2e-${stamp}@example.test`;

    // 1. Inscription (session capturée via Set-Cookie).
    const registerResponse = await apiRequest('/api/auth/register', {
      method: 'POST',
      body: { email, password: 'Correct-Horse-Battery-9!', pseudo: 'E2E Owner' },
    });
    expect(registerResponse.status, 'register').toBe(201);
    const user = (await registerResponse.json()) as { id: string };
    expect(user.id).toBeTruthy();

    // 2. Document avec contenu initial (persisté côté server).
    const docResponse = await apiRequest('/api/documents', {
      method: 'POST',
      body: { title: `E2E ${stamp}`, markdown: 'graine initiale\n' },
    });
    expect(docResponse.status, 'create document').toBe(201);
    const doc = (await docResponse.json()) as { id: string; projectId: string };

    // 3. Partage PORTÉ PAR LE PROJET du document (décision D17) — le jeton
    // n'est retourné que dans cette réponse.
    const shareResponse = await apiRequest(`/api/projects/${doc.projectId}/shares`, {
      method: 'POST',
      body: { role: 'write', expiresAt: null },
    });
    expect(shareResponse.status, 'create share').toBe(201);
    const share = (await shareResponse.json()) as { token?: string };
    expect(share.token).toBeTruthy();

    // 4. Deux clients invités via la chaîne FRONT réelle.
    const alice = createCollabDoc();
    const bob = createCollabDoc();
    initLocalUser(alice.awareness, 'Alice', '#d64545');
    initLocalUser(bob.awareness, 'Bob', '#2e7d32');

    const failures: string[] = [];
    const providerAlice = createCollabProvider({
      documentId: doc.id,
      ydoc: alice.ydoc,
      awareness: alice.awareness,
      token: share.token,
      pseudo: 'Alice',
    });
    const providerBob = createCollabProvider({
      documentId: doc.id,
      ydoc: bob.ydoc,
      awareness: bob.awareness,
      token: share.token,
      pseudo: 'Bob',
    });
    providerAlice.on('authenticationFailed', (payload: { reason?: unknown }) =>
      failures.push(`alice: ${JSON.stringify(payload.reason)}`),
    );
    providerBob.on('authenticationFailed', (payload: { reason?: unknown }) =>
      failures.push(`bob: ${JSON.stringify(payload.reason)}`),
    );

    try {
      // 5. Sync initiale : le contenu persisté arrive chez les deux clients.
      await waitFor(
        () => alice.ytext.toString().includes('graine initiale'),
        10_000,
        `sync Alice (${failures.join(' ; ') || 'pas d\'échec d\'auth'})`,
      );
      await waitFor(
        () => bob.ytext.toString().includes('graine initiale'),
        10_000,
        'sync Bob',
      );

      // 6. Édition d'Alice → converge chez Bob.
      alice.ytext.insert(0, 'Alice était ici ');
      await waitFor(
        () => bob.ytext.toString().startsWith('Alice était ici '),
        10_000,
        'convergence Alice → Bob',
      );

      // 7. Édition de Bob → converge chez Alice (Yjs résout le concurrent).
      bob.ytext.insert(bob.ytext.length, ' et Bob aussi');
      await waitFor(
        () => alice.ytext.toString().endsWith(' et Bob aussi'),
        10_000,
        'convergence Bob → Alice',
      );

      // 8. Awareness : Bob voit Alice (pseudo estampé par le server).
      await waitFor(
        () =>
          Array.from(bob.awareness.getStates().values()).some(
            (state) => (state as { user?: { pseudo?: string } }).user?.pseudo === 'Alice',
          ),
        10_000,
        'awareness Alice visible de Bob',
      );
    } finally {
      providerAlice.destroy();
      providerBob.destroy();
      alice.destroy();
      bob.destroy();
      await apiRequest(`/api/documents/${doc.id}`, { method: 'DELETE' }).catch(() => undefined);
    }
  }, 60_000);
});