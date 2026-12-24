/**
 * Tests thème clair / sombre (bascule utilisateur 2026-12-16) :
 * - le store `src/theme.ts` : persistance localStorage (`nb.theme`), valeur
 *   initiale depuis `prefers-color-scheme` si aucune clé stockée, bascule,
 *   attribution `data-theme` sur <html> ;
 * - le bouton `ThemeToggle` : rendu, `aria-pressed`, bascule effective ;
 * - l'AppShell : le bouton est présent dans la topbar et bascule le thème ;
 * - l'éditeur : suit le thème de l'app (attribut `data-editor-theme` +
 *   thème vim injecté en sombre, thème simple en clair).
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../src/api';
import { AuthProvider } from '../src/auth';
import { AppShell } from '../src/components/AppShell';
import { ThemeToggle } from '../src/components/ThemeToggle';
import { createCollabDoc } from '../src/collab/ydoc';
import { MarkdownEditor } from '../src/editor/MarkdownEditor';
import { resetTheme, setTheme, THEME_STORAGE_KEY, useTheme } from '../src/theme';
import { APP_VERSION, REPO_URL } from '../src/version';

vi.mock('../src/api', () => ({
  api: {
    me: vi.fn(),
  },
}));

const USER = { id: 'u-1', email: 'a@b.c', pseudo: 'Alice', isAdmin: false };

function htmlTheme(): string | null {
  return document.documentElement.getAttribute('data-theme');
}

function stubMatchMedia(prefersDark: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    ((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' && prefersDark,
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

beforeEach(() => {
  window.localStorage.clear();
  resetTheme();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('store de thème (src/theme.ts)', () => {
  it('sans clé stockée : préférence système, sinon clair', () => {
    stubMatchMedia(false);
    resetTheme();
    expect(useThemeSnapshot()).toBe('light');
    expect(htmlTheme()).toBe('light');
    // Aucune écriture avant action explicite de l'utilisateur.
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('sans clé stockée : préférence système sombre → sombre', () => {
    stubMatchMedia(true);
    resetTheme();
    expect(useThemeSnapshot()).toBe('dark');
    expect(htmlTheme()).toBe('dark');
  });

  it('clé stockée : elle prime sur la préférence système', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    stubMatchMedia(false);
    resetTheme();
    expect(useThemeSnapshot()).toBe('dark');
    expect(htmlTheme()).toBe('dark');
  });

  it('toggleTheme : persiste, bascule data-theme et notifie les abonnés', () => {
    const seen: string[] = [];
    function Probe() {
      const { theme } = useTheme();
      seen.push(theme);
      return <span data-testid="probe">{theme}</span>;
    }
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('light');

    // Bascule programmatique : persistance + DOM + re-render de l'abonné.
    act(() => {
      setTheme('dark');
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(htmlTheme()).toBe('dark');
    act(() => {
      setTheme('light');
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(htmlTheme()).toBe('light');
    expect(seen).toEqual(['light', 'dark', 'light']);
  });
});

/** Lit l'instantané du store via un rendu téoin (helper). */
function useThemeSnapshot(): 'light' | 'dark' {
  let value: 'light' | 'dark' = 'light';
  function Reader() {
    const { theme } = useTheme();
    value = theme;
    return null;
  }
  render(<Reader />);
  return value;
}

describe('ThemeToggle', () => {
  it('affiche la bascule, l\'état aria-pressed et bascule le thème', () => {
    render(<ThemeToggle />);
    const button = screen.getByTestId('theme-toggle');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('aria-label')).toBe('Passer au thème sombre');

    fireEvent.click(button);
    expect(htmlTheme()).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Passer au thème clair');

    fireEvent.click(button);
    expect(htmlTheme()).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('AppShell', () => {
  it('affiche le bouton de bascule dans la topbar et bascule le thème', async () => {
    vi.mocked(api.me).mockResolvedValue(USER);
    render(
      <MemoryRouter>
        <AuthProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div data-testid="outlet" />} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    const button = await screen.findByTestId('theme-toggle');
    expect(button.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(button);
    expect(htmlTheme()).toBe('dark');
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('affiche le tampon discret de version + lien dépôt GitHub dans la topbar', async () => {
    vi.mocked(api.me).mockResolvedValue(USER);
    render(
      <MemoryRouter>
        <AuthProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div data-testid="outlet" />} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    const stamp = await screen.findByTestId('version-stamp');
    // Version LUE depuis package.json (src/version) — le bump de release ne
    // casse plus ce test en dur.
    expect(stamp.textContent).toContain(`v${APP_VERSION}`);
    const link = stamp.querySelector('a');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe(REPO_URL);
    expect(link?.getAttribute('aria-label')).toMatch(/Dépôt GitHub/);
  });
});

describe('MarkdownEditor — thème éditeur', () => {
  function renderEditor() {
    // Même bundle que les autres tests éditeur (createCollabDoc : Y.Text +
    // Awareness complets, requis par yCollab).
    const bundle = createCollabDoc();
    return { ...render(<MarkdownEditor ytext={bundle.ytext} awareness={bundle.awareness} />), bundle };
  }

  it('thème clair : éditeur simple (data-editor-theme="light", pas de palette vim)', () => {
    const { container } = renderEditor();
    const host = container.querySelector('.nb-editor-host');
    expect(host?.getAttribute('data-editor-theme')).toBe('light');
    const styles = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(styles).not.toContain('--nb-vim-bg');
  });

  it('thème sombre : thème « vim » (palette via les tokens --nb-vim-*)', () => {
    // Refonte design 2026-12-17 : plus de couleurs littérales dans le
    // composant — le thème vim consomme les tokens `--nb-vim-*` de
    // styles.css (tokens avant pixels).
    act(() => {
      setTheme('dark');
    });
    const { container } = renderEditor();
    const host = container.querySelector('.nb-editor-host');
    expect(host?.getAttribute('data-editor-theme')).toBe('dark');
    const styles = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(styles).toContain('var(--nb-vim-bg)');
  });

  it('bascule du thème app → l\'éditeur suit (vue recréée avec l\'autre thème)', () => {
    const { container } = renderEditor();
    expect(container.querySelector('.nb-editor-host')?.getAttribute('data-editor-theme')).toBe('light');
    act(() => {
      setTheme('dark');
    });
    expect(container.querySelector('.nb-editor-host')?.getAttribute('data-editor-theme')).toBe('dark');
    act(() => {
      setTheme('light');
    });
    expect(container.querySelector('.nb-editor-host')?.getAttribute('data-editor-theme')).toBe('light');
  });

  it('thème sombre : curseur éclairci (règle .cm-cursor) + reset du code clôturé', () => {
    // Régressions 2026-12-17 : (1) le curseur CodeMirror est une bordure
    // NOIRE par défaut (la variante claire exige .cm-dark) → invisible sur
    // fond sombre sans règle explicite ; (2) le reset « code clôturé → mono
    // neutre » passe par la classe de ligne `nb-md-fenced`.
    act(() => {
      setTheme('dark');
    });
    renderEditor();
    const styles = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(styles).toMatch(/\.cm-cursor[^}]*var\(--nb-vim-fg\)/i);
    expect(styles).toContain('.nb-md-fenced .nb-md-code');
  });

  it('la bascule de thème PRÉSERVE le contenu : la vue recréée réaffiche ytext', () => {
    // Régression : y-codemirror ne réinjecte jamais ytext dans une vue
    // fraîchement créée — sans réalignement au montage, la bascule affichait
    // un éditeur vide alors que le document était plein.
    const { container, bundle } = renderEditor();
    act(() => {
      bundle.ytext.insert(0, '# Titre conservé\n\ncorps du document.');
    });
    expect(container.querySelector('.cm-content')?.textContent).toContain('Titre conservé');
    act(() => {
      setTheme('dark');
    });
    expect(container.querySelector('.cm-content')?.textContent).toContain('Titre conservé');
    expect(container.querySelector('.cm-content')?.textContent).toContain('corps du document.');
    expect(bundle.ytext.toString()).toContain('Titre conservé');
  });
});