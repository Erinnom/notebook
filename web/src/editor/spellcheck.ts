/**
 * editor/spellcheck.ts — intégration LanguageTool dans l'éditeur (décision
 * D19). Le proxy côté server (`/api/spellcheck`) renvoie les matches LT ;
 * ici on les mappe vers des `Diagnostic` CodeMirror : squiggles + tooltips
 * + actions de remplacement rapides (clic sur la suggestion → correction).
 *
 * Dégradation gracieuse : `available: false` (ou erreur réseau) → aucun
 * diagnostic, l'édition continue sans bruit.
 */

import { linter, type Diagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import type { SpellcheckResponse } from '../api/types';

/** Adaptateur de vérification : utilisateur (cookie) ou invité (jeton).
 *  L'appelant fournit la langue du document (champ YAML `lang`, défaut fr). */
export type SpellcheckFetch = (text: string) => Promise<SpellcheckResponse>;

/**
 * Mappe une réponse de proxy vers des diagnostics CM6. Pure (testable) :
 * offsets tel quels (UTF-16, aligné sur les positions CM), sévérité reprise,
 * suggestions → actions de remplacement (bornées par le server à 5).
 *
 * NOTE : `apply` reçoit les positions COURANTES (le document peut avoir
 * changé depuis la détection — CM6 les repositionne), d'où l'usage des
 * paramètres `from`/`to` plutôt que des offsets capturés.
 */
export function toDiagnostics(response: SpellcheckResponse): Diagnostic[] {
  if (!response.available) return [];
  return response.matches.map((match) => ({
    from: match.from,
    to: match.to,
    severity: match.severity === 'error' ? 'error' : 'warning',
    message: match.message,
    source: 'LanguageTool',
    actions: match.replacements.map((replacement) => ({
      name: replacement,
      apply: (view: EditorView, from: number, to: number): void => {
        view.dispatch({ changes: { from, to, insert: replacement } });
      },
    })),
  }));
}

/** Extension `linter` : vérification différée (750 ms après la dernière
 *  frappe — valeur par défaut de CM6, rappelée ici pour clarté), silence
 *  total en cas d'indisponibilité.
 *
 *  Garde de génération : une réponse tarde parfois derrière une frappe
 *  suivante ; seule la DERNIÈRE requête aboutit en diagnostics (les
 *  réponses périmées sont écartées). */
export function spellcheckLinter(fetchSpellcheck: SpellcheckFetch) {
  let generation = 0;
  return linter(async (view: EditorView): Promise<Diagnostic[]> => {
    const text = view.state.doc.toString();
    if (!text.trim()) return [];
    const mine = ++generation;
    try {
      const response = await fetchSpellcheck(text);
      if (mine !== generation) return [];
      return toDiagnostics(response);
    } catch {
      // Erreur réseau ou serveur : on ne remonte rien (dégradation D19).
      return [];
    }
  }, { delay: 750 });
}