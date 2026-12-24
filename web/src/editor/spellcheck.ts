/**
 * editor/spellcheck.ts — intégration LanguageTool dans l'éditeur (décision
 * D19). Le proxy côté server (`/api/spellcheck`) renvoie les matches LT ;
 * ici on les mappe vers des `Diagnostic` CodeMirror : squiggles + tooltips
 * + actions de remplacement rapides (clic sur la suggestion → correction).
 *
 * Exclusions (bug 2026-12-22 D22, mathématiques D35, divs pandoc D36,
 * tableaux D37) : les blocs de code, le code inline, les images, les
 * mathématiques TeX (`$…$`, `$$…$$`), les LIGNES DE MARQUEUR des divs
 * pandoc (`::: note`, clôture `:::`) et la LIGNE DE SÉPARATION des
 * tableaux pipe (`|:---|---:|`) ne sont PAS fournis à LanguageTool —
 * vidées en espaces (sauts de ligne préservés) avant l'envoi, offsets
 * inchangés. Le CONTENU des divs et des cellules reste vérifié.
 *
 * Dégradation gracieuse : `available: false` (ou erreur réseau) → aucun
 * diagnostic, l'édition continue sans bruit.
 */

import { linter, type Diagnostic } from '@codemirror/lint';
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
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

/** Syntaxes d'IMAGE : inline `![alt](src)`, référence `![alt][ref]` /
 *  `![alt][]`, raccourci `![alt]`, HTML `<img …>`. Regex — lezer-markdown
 *  ne possède pas de nœud Image. */
const IMAGE_RE = /!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])?|<img\b[^>]*>/gi;

/**
 * Mathématiques TeX (extension pandoc `tex_math_dollars`, activée par défaut
 * — règles vérifiées contre pandoc 3.14). Lezer-markdown ne possède AUCUN
 * nœud math (les `$` sont du texte brut dans un paragraphe), d'où une regex,
 * comme pour les images.
 *  - display `$$…$$` : contenu quelconque, multi-lignes — pandoc traite
 *    « a $$ b $$ c » et « $$\nx\n$$ » comme du math display ;
 *  - inline `$…$` : non-espace à droite de l'ouverture ; clôture avec
 *    non-espace à gauche ET suivi d'AUCUN chiffre (règle devise : « $50 et
 *    $60 » n'est pas du math) ; saut de ligne simple toléré, ligne vide NON
 *    (bloquée par `(?!\n\n)`) ; `\$` échappé n'ouvre pas.
 */
const MATH_RE =
  /\$\$[\s\S]+?\$\$|(?<!\\)(?<!\$)\$(?!\s)(?:(?!\n\n)[^$\\]|\\[\s\S])+?(?<!\s)\$(?!\d)/g;

/**
 * Marqueurs de « fenced divs » pandoc : lignes commençant par 3 deux-points
 * ou plus (`::: note`, `::: {.info}`, `:::: danger`, clôture `:::`), avec
 * jusqu'à 3 espaces d'indentation (blocs CommonMark). SEULS les marqueurs
 * sont exclus — le CONTENU du div reste vérifié orthographiquement. Sans
 * cette exclusion, les `::` des marqueurs déclenchaient la règle française
 * « les deux-points sont précédés d'une espace insécable » → squiggles sur
 * les lignes `:::`. Lezer-markdown n'a aucun nœud div (les lignes restent
 * des paragraphes — arbre vérifié) → regex par ligne, comme images/maths.
 */
const DIV_FENCE_RE = /^ {0,3}:::+[^\n]*/gm;

/**
 * Ligne de SÉPARATION des tableaux GFM/pandoc (`|:---|:---|---:|`,
 * `|---|`, `:---:` …) : uniquement des pipes, tirets et deux-points
 * d'alignement, avec au plus un pipe de bordage. Sans exclusion, les
 * `:` des alignements déclenchaient la règle française « les deux-points
 * sont précédés d'une espace insécable » → squiggles sur la ligne de
 * séparations. Le CONTENU des cellules reste vérifié (seule la structure
 * est exclue). Lezer-markdown n'a pas de nœud table pipe → regex par
 * ligne. Une ligne de tirets pure (titre setext `---`) matche aussi :
 * inertes pour LT, vidage sans danger.
 */
const DELIM_ROW_RE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/gm;

/** Nœuds lezer-markdown = « code » exclu de la vérification. */
const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

/**
 * Régions fusionnées exclues de la vérification (code clôturé/indenté,
 * inline, images, maths, lignes de marqueur des divs `:::`, ligne de
 * séparation des tableaux pipe) — coordonnées du document ORIGINAL.
 * Utilisées par `isBlankedMatch` pour écarter les diagnostics LanguageTool
 * qui ne retombent que sur du texte vidé (bruit : la règle « espace répété »
 * de LT se déclenche sur les lignes vidées en espaces, squiggles parasites
 * sur les clôtures).
 */
export function strippedRanges(state: EditorState): Array<[number, number]> {
  const text = state.doc.toString();
  const ranges: Array<[number, number]> = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      if (CODE_NODES.has(node.name)) {
        ranges.push([node.from, node.to]);
        return false; // pas de descendants : le nœud couvre tout
      }
    },
  });
  for (const match of text.matchAll(IMAGE_RE)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  for (const match of text.matchAll(MATH_RE)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  for (const match of text.matchAll(DIV_FENCE_RE)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  for (const match of text.matchAll(DELIM_ROW_RE)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  if (ranges.length === 0) return [];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [from, to] of ranges) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/**
 * Vrai si le match ne retombe QUE sur une région vidée : intersecte une
 * exclusion ET le texte fourni à LT (vidé) n'a rien de visible sur
 * [from, to). Un match de prose (même « espace répété ») ne croise aucune
 * exclusion → conservé. Un match sur ligne/clôture vidée → écarté.
 */
export function isBlankedMatch(
  stripped: string,
  ranges: Array<[number, number]>,
  from: number,
  to: number,
): boolean {
  if (stripped.slice(from, to).trim() !== '') return false;
  return ranges.some(([a, b]) => from < b && to > a);
}

/**
 * Retire du texte FOURNI À LANGUAGE TOOL les blocs de code (clôturés et
 * indentés), le code inline, les images, les mathématiques TeX et les lignes
 * de marqueur des divs pandoc `:::` (D22/D35/D36).
 *
 * Méthode : le VIDAGE — chaque caractère exclu devient un espace (les
 * `\n` sont préservés pour que LT garde la structure paragraphique).
 * Longueur et positions inchangées → les offsets des matches LT restent
 * alignés sur les positions CM (UTF-16), `toDiagnostics` est inchangé,
 * aucun remapping.
 *
 * Détection du code = ARBRE DE SYNTAXE lezer (déjà parseur de l'éditeur,
 * `markdownExtensions()` toujours présent) : CommonMark exact — clôtures
 * avec info, clôture plus longue que l'ouverture, blocs indentés en
 * contexte (liste, paragraphe). Images, mathématiques, marqueurs `:::` et
 * ligne de séparation des tableaux = regex (lezer n'a ni nœud Image, ni
 * nœud math, ni nœud div, ni nœud table pipe). Les chevauchements (image,
 * math, `:::` ou `|:---|` dans un bloc code) sont fusionnés avant le
 * vidage.
 */
export function stripForSpellcheck(state: EditorState): string {
  const text = state.doc.toString();
  const merged = strippedRanges(state);
  if (merged.length === 0) return text;
  // split('') découpe en unités UTF-16 : chaque demi-surrogat devient un
  // espace, la longueur est exactement préservée.
  const chars = text.split('');
  for (const [from, to] of merged) {
    for (let i = from; i < to; i++) {
      const c = chars[i];
      if (c !== '\n' && c !== '\r') chars[i] = ' ';
    }
  }
  return chars.join('');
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
    // Code + images vidés : seul le texte prozaïque part à LT (D22).
    const ranges = strippedRanges(view.state);
    const text = stripForSpellcheck(view.state);
    if (!text.trim()) return [];
    const mine = ++generation;
    try {
      const response = await fetchSpellcheck(text);
      if (mine !== generation) return [];
      // Écarter les matches qui ne retombent que sur du texte vidé
      // (règles de style LT sur les lignes vidées — squiggles parasites).
      const matches = response.matches.filter(
        (match) => !isBlankedMatch(text, ranges, match.from, match.to),
      );
      return toDiagnostics({ ...response, matches });
    } catch {
      // Erreur réseau ou serveur : on ne remonte rien (dégradation D19).
      return [];
    }
  }, { delay: 750 });
}