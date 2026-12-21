/**
 * source-map.ts — localiser un élément de l'APERÇU dans le code Markdown
 * (exigence utilisateur 2026-12-21 : double-clic sur l'aperçu rapide ou le
 * PDF fidèle → le curseur se place exactement là dans la source). décision
 * D20 (`docs/decisions.md`).
 *
 * Principe : ni le HTML du worker (pandoc) ni le PDF ne portent de positions
 * source. On compare donc des TEXTES NORMALISÉS :
 * - côté source : `canonizeSource` retire la syntaxe Markdown (marqueurs de
 *   titres/citations/listes, emphase, liens/images/code, renvois de notes de
 *   bas de page, HTML brut, frontmatter) en conservant la correspondance
 *   caractère → offset (`map[i]` = offset source du caractère canonique i) ;
 * - côté rendu : `normalizeRendered` replie la typographie pandoc (apostrophes
 *   et guillemets courbes, tires cadratins/divis, points de suspension,
 *   espacements insécables…) et collapse les espaces ;
 * - le TEXTE du bloc cliqué est d'abord recherché dans le canon (il localise
 *   la région et désambiguïse les doublons) ; puis le SOUS-TEXTE cliqué — le
 *   mot sélectionné par le double-clic natif du navigateur — est recherché
 *   DANS cette région : le curseur se pose exactement sur le mot.
 *
 * Dégradation : aucun match → `null` (le double-clic ne fait rien). Les cas
 * ambigus (doublons, renvois de notes) ont des replis documentés dans
 * `resolveTargetOffset` et `locate`.
 */

/** Ce que l'on sait de l'élément cliqué dans un aperçu. */
export interface SourceTarget {
  /** Texte rendu du bloc cliqué (paragraphe, titre, ligne…) — contexte de
   *  désambiguïsation (`null` si non cherchable). */
  text: string | null;
  /** Sous-texte cliqué (mot sélectionné par le double-clic, élément inline)
   *  — affine la position : le curseur se pose exactement sur ce sous-texte. */
  focus?: string | null;
  /** Source d'une image (repli littéral — jamais un `data:` URI, le worker
   *  inline les images : seul un `asset:<id>`/URL non inlinée est utile). */
  src?: string | null;
  /** Séparateur horizontal (`<hr>`) : aucun texte, on cherche la ligne HR. */
  hr?: boolean;
}

/* ------------------------------------------------------------------ */
/* Repli typographique                                                 */
/* ------------------------------------------------------------------ */

/** Replie un caractère vers sa forme « neutre » (celle qu'un auteur tape
 *  dans la source). Identique appliqué AU CANON ET AU TEXTE RENDU : les
 *  deux côtés comparables même l'auteur a tapé des caractères typographiques. */
function foldChar(ch: string): string {
  switch (ch) {
    case '\u00a0': // espace insécable
      return ' ';
    case '\u2018':
    case '\u2019':
    case '\u201a':
    case '\u201b':
      return "'";
    case '\u201c':
    case '\u201d':
    case '\u201e':
    case '\u201f':
      return '"';
    case '\u2010':
    case '\u2011':
    case '\u2012':
    case '\u2013':
    case '\u2014':
    case '\u2015':
      return '-';
    case '\u2026':
      return '...';
    case '\u00ad': // soft hyphen
    case '\u200b':
    case '\u200c':
    case '\u200d':
    case '\ufeff':
      return '';
    default:
      return ch;
  }
}

/** Texte rendu → forme comparable : repli typographique + espaces collapsés. */
export function normalizeRendered(text: string): string {
  let out = '';
  for (const ch of text) out += foldChar(ch);
  return out.replace(/\s+/g, ' ').trim();
}

/* ------------------------------------------------------------------ */
/* Canon de la source Markdown                                        */
/* ------------------------------------------------------------------ */

/** Un caractère canonique + son offset dans la source d'origine. */
interface CanonChar {
  ch: string;
  at: number;
}

function pushFolded(ch: string, at: number, out: CanonChar[]): void {
  const folded = foldChar(ch);
  for (const f of folded) out.push({ ch: f, at });
}

/** Index du `]` fermant le `[` en `openIdx` (imbrication autorisée). -1. */
function findBracketClose(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === '\\') {
      i++;
      continue;
    }
    if (s[i] === '[') depth++;
    else if (s[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Index du `)` fermant le `(` en `openIdx` (imbrication + échappements). */
function findParenClose(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === '\\') {
      i++;
      continue;
    }
    if (s[i] === '(') depth++;
    else if (s[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Index d'une run de exactement `n` backticks à partir de `from`. -1. */
function findTickRun(s: string, from: number, n: number): number {
  for (let i = from; i < s.length; i++) {
    if (s[i] !== '`') continue;
    let k = 0;
    while (s[i + k] === '`') k++;
    if (k === n) return i;
    i += k - 1;
  }
  return -1;
}

const AUTOLINK_RE = /^<(?:[a-z][a-z0-9+.-]*:[^\s<>]*|www\.[^\s<>]*)>/i;
const HTML_TAG_RE = /^<\/?[a-zA-Z][^>]*>/;

/**
 * Canonise une ligne de texte BRUT (syntaxe inline seulement — les marqueurs
 * de début de ligne sont traités par l'appelant). Les offsets émis sont
 * absolus (`base` = offset de la ligne dans la source).
 */
function canonInline(line: string, base: number, out: CanonChar[]): void {
  let i = 0;
  while (i < line.length) {
    const c = line[i];

    // Échappement `\x` : le caractère suivi est littéral (rendered pareil).
    if (c === '\\' && i + 1 < line.length) {
      pushFolded(line[i + 1] ?? '', base + i + 1, out);
      i += 2;
      continue;
    }

    // Renvoi de note de bas de page `[^label]` : rendu en exposant NUMÉROTÉ —
    // le canon l'omet (le repli « digits retirés » de `locate` absorbe le
    // numéro qui, lui, apparaît dans le texte rendu).
    if (c === '[' && line[i + 1] === '^') {
      const close = findBracketClose(line, i);
      if (close > 0) {
        i = close + 1;
        continue;
      }
    }

    // Image `![alt](src)` : l'alt devient le texte cherchable.
    if (c === '!' && line[i + 1] === '[') {
      const close = findBracketClose(line, i + 1);
      if (close > 0) {
        canonInline(line.slice(i + 2, close), base + i + 2, out);
        i = close + 1;
        if (line[i] === '(') {
          const parenClose = findParenClose(line, i);
          i = parenClose > 0 ? parenClose + 1 : i;
        }
        continue;
      }
    }

    // Lien `[texte](url)` / `[texte][ref]` / `[texte]` : le texte reste.
    if (c === '[') {
      const close = findBracketClose(line, i);
      if (close > 0) {
        canonInline(line.slice(i + 1, close), base + i + 1, out);
        i = close + 1;
        if (line[i] === '(') {
          const parenClose = findParenClose(line, i);
          i = parenClose > 0 ? parenClose + 1 : i;
        } else if (line[i] === '[') {
          const close2 = findBracketClose(line, i);
          i = close2 > 0 ? close2 + 1 : i;
        }
        continue;
      }
      pushFolded(c, base + i, out);
      i++;
      continue;
    }

    // Code inline `` `…` `` : le contenu reste (rendered idem, hors ticks).
    if (c === '`') {
      let n = 0;
      while (line[i + n] === '`') n++;
      const closeIdx = findTickRun(line, i + n, n);
      if (closeIdx > 0) {
        canonInline(line.slice(i + n, closeIdx), base + i + n, out);
        i = closeIdx + n;
        continue;
      }
      pushFolded(c, base + i, out);
      i++;
      continue;
    }

    if (c === '<') {
      // Commentaire HTML <!-- … --> : rien dans le rendu.
      if (line.startsWith('<!--', i)) {
        const end = line.indexOf('-->', i + 4);
        i = end > 0 ? end + 3 : i + 1;
        continue;
      }
      // Autolien <https://…> : l'URL est le texte rendu.
      const auto = AUTOLINK_RE.exec(line.slice(i));
      if (auto) {
        canonInline(auto[0].slice(1, -1), base + i + 1, out);
        i += auto[0].length;
        continue;
      }
      // Balise HTML : pas de texte dans le rendu.
      const tag = HTML_TAG_RE.exec(line.slice(i));
      if (tag) {
        i += tag[0].length;
        continue;
      }
    }

    // Barré `~~…~~` et strong `**…**` : marqueurs omissions.
    if (c === '~' && line[i + 1] === '~') {
      i += 2;
      continue;
    }
    if (c === '*' && line[i + 1] === '*') {
      i += 2;
      continue;
    }
    // Emphase `*` : omission simple (les astérisques intramots sont rares ;
    // `\*` est couvert par l'échappement).
    if (c === '*') {
      i++;
      continue;
    }
    // Strong `__` : omission. Emphase `_` : SEULEMENT aux frontières de mots
    // (snake_case intact — rendered non emphasisé non plus).
    if (c === '_' && line[i + 1] === '_') {
      i += 2;
      continue;
    }
    if (c === '_') {
      const prev = (i > 0 ? line[i - 1] : ' ') ?? ' ';
      const next = line[i + 1] ?? ' ';
      if (!/[A-Za-z0-9]/.test(prev) || !/[A-Za-z0-9]/.test(next)) {
        i++;
        continue;
      }
    }

    pushFolded(c ?? '', base + i, out);
    i++;
  }
}

/** Frontmatter YAML : ligne 0 = `---` ET délimiteur de fermeture trouvé. */
function frontmatterEnd(lines: string[]): number {
  if (lines.length === 0 || !/^\s{0,3}---\s*$/.test(lines[0] ?? '')) return -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^\s{0,3}(---|\.\.\.)\s*$/.test(lines[i] ?? '')) return i;
  }
  return -1; // pas de fermeture : c'est une HR, pas du frontmatter
}

const HR_LINE_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const SETEXT_RE = /^\s{0,3}=+\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^\s{0,3}#{1,6}(?:\s+|$)/;
const QUOTE_RE = /^\s{0,3}> ?/;
const FN_DEF_RE = /^\s{0,3}\[\^[^\]\s]+\]: ?/;
const LIST_RE = /^\s{0,20}(?:[-*+]|\d{1,9}[.)]) +(?:\[[ xX]\] +)?/;

/**
 * Canonise la source Markdown : texte comparable au texte rendu, avec la
 * correspondance offset. La syntaxe de BLOC (titres, citations, listes,
 * clôtures, HR, frontmatter, définitions de notes) est retirée ; la syntaxe
 * INLINE est retirée par `canonInline`. Les espaces (y compris les sauts de
 * ligne, synthétisés entre lignes) sont collapsés en UN espace — identique
 * côté `normalizeRendered`.
 */
export function canonizeSource(source: string): { canon: string; map: number[] } {
  const lines = source.split('\n');
  const fmEnd = frontmatterEnd(lines);
  const out: CanonChar[] = [];
  let offset = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li] ?? '';
    const lineBase = offset;
    offset += line.length + 1; // + le saut de ligne

    // Séparateur de ligne (synthétique) : les paragraphes rendus sont
    // séparés par des espaces après collapse — la source doit l'être aussi.
    if (li > 0) out.push({ ch: ' ', at: lineBase - 1 });

    if (fmEnd >= 0 && li <= fmEnd) continue;

    // Clôtures/ouvertures de bloc de code (la ligne elle-même ne rend rien).
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const fenceChars = fence[1] ?? '';
      if (!inFence) {
        inFence = true;
        fenceChar = fenceChars[0] ?? '';
        fenceLen = fenceChars.length;
      } else if (
        fenceChars[0] === fenceChar &&
        fenceChars.length >= fenceLen &&
        line.slice(fence[0].length).trim() === ''
      ) {
        inFence = false;
      }
      continue;
    }
    // Contenu de bloc clôturé : tel quel (le collapse absorbe l'indentation).
    if (inFence) {
      for (let i = 0; i < line.length; i++) pushFolded(line[i] ?? '', lineBase + i, out);
      continue;
    }

    if (HR_LINE_RE.test(line)) continue; // HR : rien dans le rendu
    if (SETEXT_RE.test(line)) continue; // soulignement de titre setext
    if (HEADING_RE.test(line)) {
      const marker = /^\s{0,3}#{1,6} ?/.exec(line);
      if (marker) {
        canonInline(line.slice(marker[0].length), lineBase + marker[0].length, out);
      }
      continue;
    }
    const fnDef = FN_DEF_RE.exec(line);
    if (fnDef) {
      canonInline(line.slice(fnDef[0].length), lineBase + fnDef[0].length, out);
      continue;
    }
    const quote = QUOTE_RE.exec(line);
    if (quote) {
      canonInline(line.slice(quote[0].length), lineBase + quote[0].length, out);
      continue;
    }
    const list = LIST_RE.exec(line);
    if (list) {
      canonInline(line.slice(list[0].length), lineBase + list[0].length, out);
      continue;
    }

    canonInline(line, lineBase, out);
  }

  // Collapse des espaces runs (y compris les synthétiques) en UN espace,
  // mappé sur le PREMIER caractère de la run ; puis trim.
  const parts: string[] = [];
  const map: number[] = [];
  let prevSpace = true; // leading trim
  for (const { ch, at } of out) {
    if (/\s/.test(ch)) {
      if (!prevSpace) {
        parts.push(' ');
        map.push(at);
        prevSpace = true;
      }
    } else {
      parts.push(ch);
      map.push(at);
      prevSpace = false;
    }
  }
  while (map.length > 0 && /\s/.test(parts.at(-1) ?? ' ')) {
    parts.pop();
    map.pop();
  }
  return { canon: parts.join(''), map };
}

/* ------------------------------------------------------------------ */
/* Recherche                                                           */
/* ------------------------------------------------------------------ */

/** Région localisée dans le canon : `[idx, idx + len)`. */
interface CanonMatch {
  idx: number;
  len: number;
}

/**
 * Recherche `needle` dans le canon, avec replis progressifs :
 * 1. match intégral ;
 * 2. chiffres RETIRÉS — les renvois de notes de bas de page rendus portent
 *    un numéro exposant collé au texte (« texte1 fin » vs canon « texte fin ») ;
 * 3. plus LONG préfixe de mots, puis plus LONG suffixe — un élément rendu
 *    peut contenir du texte absent de la source (en-têtes décoratifs
 *    « Page 3 — … », numéros de page…) ; le plus long préfixe/suffixe qui
 *    matche donne une position proche et utile.
 */
function locate(canon: string, needle: string): CanonMatch | null {
  if (!needle) return null;
  const full = canon.indexOf(needle);
  if (full >= 0) return { idx: full, len: needle.length };

  const noDigits = needle.replace(/\d+/g, '').replace(/\s{2,}/g, ' ').trim();
  if (noDigits && noDigits !== needle) {
    const idx = canon.indexOf(noDigits);
    if (idx >= 0) return { idx, len: noDigits.length };
  }

  const words = needle.split(' ');
  for (let k = words.length - 1; k >= 1; k--) {
    const prefix = words.slice(0, k).join(' ');
    const idx = canon.indexOf(prefix);
    if (idx >= 0) return { idx, len: prefix.length };
  }
  for (let k = 1; k < words.length; k++) {
    const suffix = words.slice(words.length - k).join(' ');
    const idx = canon.indexOf(suffix);
    if (idx >= 0) return { idx, len: suffix.length };
  }
  return null;
}

/**
 * Résout une cible cliquée vers un offset source (ou `null`).
 *
 * Le texte du bloc (`target.text`) est d'abord recherché : il localise la
 * région et désambiguïse les doublons. Puis le sous-texte cliqué
 * (`target.focus` — mot sélectionné par le double-clic) est recherché DANS
 * cette région : le curseur se pose exactement sur lui. Sans focus (ou focus
 * absent de la région), le curseur se pose en début de bloc.
 *
 * Replis : image non inlinée (jeton `asset:<id>` cherché littéralement) ;
 * `<hr>` (première ligne HR de la source).
 */
export function resolveTargetOffset(source: string, target: SourceTarget): number | null {
  const needle = target.text ? normalizeRendered(target.text) : '';
  const focus = target.focus ? normalizeRendered(target.focus) : '';

  if (needle || focus) {
    const { canon, map } = canonizeSource(source);
    const match = needle ? locate(canon, needle) : null;
    const base = match ?? (focus ? locate(canon, focus) : null);
    if (base) {
      // Affinage : le mot cliqué dans la région du bloc → offset exact.
      if (match && focus && focus.length < base.len) {
        const rel = canon.indexOf(focus, base.idx);
        if (rel >= 0 && rel < base.idx + base.len) {
          const off = map[rel];
          if (typeof off === 'number') return off;
        }
      }
      const off = map[base.idx];
      return typeof off === 'number' ? off : null;
    }
  }

  // Image non inlinée : le jeton (`asset:<id>` ou URL) est cherchable littéral.
  if (target.src && !target.src.startsWith('data:')) {
    const idx = source.indexOf(target.src);
    if (idx >= 0) return idx;
  }
  if (target.hr) {
    let off = 0;
    for (const line of source.split('\n')) {
      if (HR_LINE_RE.test(line)) return off;
      off += line.length + 1;
    }
  }
  return null;
}

/** Offset du début de `renderedText` dans `source` (ou `null`). */
export function findSourceOffset(source: string, renderedText: string): number | null {
  return resolveTargetOffset(source, { text: renderedText });
}

/* ------------------------------------------------------------------ */
/* Extraction depuis le DOM d'un aperçu                               */
/* ------------------------------------------------------------------ */

/** Unités « bloc » significatives : l'élément le plus proche dans cette liste
 *  porte le texte cherchable (une cellule de tableau isolée, pas la table). */
const BLOCK_SELECTOR =
  'td, th, caption, figcaption, pre, code, h1, h2, h3, h4, h5, h6, p, li, blockquote, dt, dd';

/** Éléments inline dont le texte cible le mot/la séquence cliquée. */
const INLINE_SELECTOR = 'a, code, strong, em, del, s, ins, mark, kbd, sup, sub';

/**
 * Cible à partir de l'élément cliqué dans le DOM rendu.
 * - `selectionText` : mot sélectionné par le navigateur (double-clic natif) —
 *   focus le plus fidèle du clic ;
 * - image : alt (texte cherchable) + src (repli littéral) ;
 * - `<hr>` : cible spéciale (ligne HR) ;
 * - sinon : texte de l'unité bloc la plus proche (cellule, titre, paragraphe,
 *   élément de liste, code…) comme CONTEXTE, et élément inline cliqué (lien,
 *   emphase, code…) comme focus.
 */
export function targetFromElement(el: Element, selectionText?: string | null): SourceTarget | null {
  const img = el.closest('img');
  if (img) {
    const alt = img.getAttribute('alt');
    return {
      text: alt !== null && alt.trim() ? alt.trim() : null,
      src: img.getAttribute('src'),
      focus: null,
    };
  }
  if (el.closest('hr')) return { text: null, hr: true };
  const block = el.closest(BLOCK_SELECTOR);
  const unit = block ?? el;
  const blockText = (unit.textContent ?? '').trim();
  const inline = el.closest(INLINE_SELECTOR);
  const inlineText = inline && inline !== unit ? (inline.textContent ?? '').trim() : '';
  const selected = (selectionText ?? '').trim();
  const focus = selected || inlineText || null;
  if (!blockText && !focus) return null;
  return { text: blockText || null, focus };
}