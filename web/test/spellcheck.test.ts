/**
 * Tests du mapping orthographe → diagnostics CodeMirror (décision D19).
 * `toDiagnostics` est pur : réponse du proxy server → Diagnostic[] (squiggles,
 * sévérités, actions de remplacement). La dégradation gracieuse
 * (`available: false`) produit zéro diagnostic, sans erreur.
 */

import { describe, expect, it, vi } from 'vitest';
import type { EditorView } from '@codemirror/view';

import { toDiagnostics } from '../src/editor/spellcheck';
import type { SpellcheckResponse } from '../src/api/types';

const viewStub = () => ({ dispatch: vi.fn() }) as unknown as EditorView & {
  dispatch: ReturnType<typeof vi.fn>;
};

describe('toDiagnostics (orthographe LanguageTool)', () => {
  it('available false → aucun diagnostic (dégradation gracieuse)', () => {
    const response: SpellcheckResponse = { available: false, language: 'fr', matches: [] };
    expect(toDiagnostics(response)).toEqual([]);
  });

  it('mappe offsets, sévérités et source ; actions = suggestions', () => {
    const response: SpellcheckResponse = {
      available: true,
      language: 'fr',
      matches: [
        {
          from: 3,
          to: 11,
          severity: 'error',
          message: "Faute d'orthographe",
          replacements: ['bonjour', 'bonjours'],
        },
        {
          from: 20,
          to: 22,
          severity: 'warning',
          message: 'Accord sujet-verbe',
          replacements: [],
        },
      ],
    };
    const diagnostics = toDiagnostics(response);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatchObject({
      from: 3,
      to: 11,
      severity: 'error',
      source: 'LanguageTool',
    });
    expect(diagnostics[0]!.actions).toHaveLength(2);
    expect(diagnostics[0]!.actions![0]!.name).toBe('bonjour');
    // Sévérité warning conservée, sans actions (pas de suggestion).
    expect(diagnostics[1]!.severity).toBe('warning');
    expect(diagnostics[1]!.actions).toEqual([]);
  });

  it("l'action de remplacement dispatche la correction aux positions courantes", () => {
    const view = viewStub();
    const response: SpellcheckResponse = {
      available: true,
      language: 'fr',
      matches: [
        { from: 3, to: 11, severity: 'error', message: 'x', replacements: ['bonjour'] },
      ],
    };
    const [diagnostic] = toDiagnostics(response);
    // CM6 passe les positions COURANTES (le doc peut avoir bougé) :
    // apply(view, from, to) — ici 7→14 après une insertion antérieure.
    diagnostic!.actions![0]!.apply(view, 7, 15);
    expect(view.dispatch).toHaveBeenCalledWith({
      changes: { from: 7, to: 15, insert: 'bonjour' },
    });
  });
});