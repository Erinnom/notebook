/**
 * Frontmatter YAML du document (bloc `---` initial du markdown).
 *
 * Source des variables du template PDF (contrat render-job.md §6 : clés
 * consommées par `worker/filters/metadata.lua` + le template du thème ;
 * registre de thèmes `worker/style/themes/<slug>/`, clé `theme:`).
 *
 * Contrats de cette implémentation :
 * - le panneau « En-tête YAML » n'expose QUE des champs fixes (aucune clé
 *   libre : « seulement les champs à remplir, rien à rajouter ») ;
 * - les clés inconnues du bloc sont CONSERVÉES intactes au round-trip
 *   (lignes brutes conservées, commentaires joints à leur entrée) ;
 * - un champ vidé au moment de l'application retire la clé du YAML ;
 * - l'écriture passe par le Y.Text (même chaîne collaborative que l'éditeur)
 *   via `applyFrontmatter` — opération atomique en tête du document.
 *
 * Parseur YAML volontairement minimal (scalaires + listes d'auteurs +
 * booléens) : le contrat n'impose qu'un sous-ensemble, et pandoc reparse le
 * bloc à l'enqueue du rendu — ce module ne fait que lire/écrire fidèlement.
 */

import type * as Y from 'yjs';

/* ------------------------------------------------------------------ */
/* Registre de thèmes (miroir de worker/style/themes/, contrat §5/§6) */

/**
 * Slugs du registre de thèmes : chaque dossier de `worker/style/themes/`
 * porte `template.latex` + `template-style.sty` (et éventuellement des
 * `filters/*.lua`). Clé absente ou hors allowlist côté worker → `default`.
 */
export const THEME_SLUGS = ['default', 'sobre'] as const;

/* ------------------------------------------------------------------ */
/* Champs du panneau                                                   */

/** Valeurs éditables du panneau — une ligne par auteur pour `authors`. */
export interface FrontmatterFields {
  // Identité
  title: string;
  subtitle: string;
  authors: string[];
  date: string;
  institution: string;
  version: string;
  confidentiality: string;
  copyright: string;
  // Structure
  toc: boolean;
  tocDepth: string;
  tocTitle: string;
  numberSections: boolean;
  secnumDepth: string;
  abstract: string;
  abstractTitle: string;
  // Apparence
  accent: string;
  lang: string;
  logo: string;
  theme: string;
  // Avancé
  changelogTitle: string;
}

/** Valeurs par défaut (tout vide / désactivé). */
export function emptyFields(): FrontmatterFields {
  return {
    title: '',
    subtitle: '',
    authors: [],
    date: '',
    institution: '',
    version: '',
    confidentiality: '',
    copyright: '',
    toc: false,
    tocDepth: '',
    tocTitle: '',
    numberSections: false,
    secnumDepth: '',
    abstract: '',
    abstractTitle: '',
    accent: '',
    lang: '',
    logo: '',
    theme: '',
    changelogTitle: '',
  };
}

/* ------------------------------------------------------------------ */
/* Parse du bloc                                                       */

/** Entrée du bloc : clé racine + lignes brutes (commentaires joints). */
interface FmEntry {
  key: string;
  comments: string[];
  /** Lignes brutes de l'entrée (première = `clé: valeur`, suivantes = continuation/liste). */
  lines: string[];
}

export interface ParsedFrontmatter {
  hasBlock: boolean;
  /** Offset juste après la ligne fermante `---` (avant le saut de ligne suivant). */
  blockEnd: number;
  entries: FmEntry[];
  /** Commentaires en fin de bloc (après la dernière entrée). */
  trailingComments: string[];
}

const BLOCK_START_RE = /^---[ \t]*\r?\n/;
const BLOCK_END_LINE_RE = /^---[ \t]*$/;
const KEY_LINE_RE = /^([A-Za-z0-9_.-]+):(?:[ \t]|$)(.*)$/;
const LIST_ITEM_RE = /^\s*-\s*(.*)$/;

/**
 * Parse le bloc `---` initial (celui que pandoc traite en YAML metadata).
 * Un `---` non fermé (ou en corps de document) n'est PAS un frontmatter.
 */
export function parseFrontmatter(text: string): ParsedFrontmatter {
  const empty: ParsedFrontmatter = { hasBlock: false, blockEnd: 0, entries: [], trailingComments: [] };
  if (!BLOCK_START_RE.test(text)) return empty;

  // Découpe en lignes avec offsets de début.
  const lines: Array<{ start: number; content: string }> = [];
  let offset = 0;
  for (const raw of text.split('\n')) {
    lines.push({ start: offset, content: raw });
    offset += raw.length + 1;
  }

  // Ligne fermante : premier `---` nu après la ligne d'ouverture.
  let closeIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (BLOCK_END_LINE_RE.test(lines[i]!.content)) {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) return empty;

  const blockEnd = lines[closeIndex]!.start + lines[closeIndex]!.content.length;

  // Parse des entrées entre l'ouverture et la fermeture.
  const entries: FmEntry[] = [];
  const trailingComments: string[] = [];
  let pendingComments: string[] = [];
  for (let i = 1; i < closeIndex; i++) {
    const line = lines[i]!.content;
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (line.startsWith('#')) {
      pendingComments.push(line);
      continue;
    }
    const keyMatch = KEY_LINE_RE.exec(line);
    if (keyMatch) {
      entries.push({ key: keyMatch[1]!, comments: pendingComments, lines: [line] });
      pendingComments = [];
      continue;
    }
    const last = entries[entries.length - 1];
    if (last) last.lines.push(line);
    // Ligne orpheline (pas d'entrée précédente) : ignorée (rien à attacher).
  }
  trailingComments.push(...pendingComments);

  return { hasBlock: true, blockEnd, entries, trailingComments };
}

/** Retire les guillemets YAML simples/doubles d'un scalaire. */
function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s
      .slice(1, -1)
      .replace(/\\(n|t|\\|")/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

/** Sépare une liste YAML fluide `[a, b]` en éléments (guillemets retirés). */
function splitFlowList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (inner.trim() === '') return [];
  return inner
    .split(',')
    .map((item) => unquote(item))
    .filter((item) => item !== '');
}

/** Valeur scalaire d'une entrée (inline d'abord, sinon repli sur la continuation). */
function entryScalar(entry: FmEntry): string {
  const inline = KEY_LINE_RE.exec(entry.lines[0] ?? '')?.[2] ?? '';
  if (inline.trim() !== '') return unquote(inline);
  const continuation = entry.lines
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .join(' ');
  return unquote(continuation);
}

/** Liste d'auteurs : forme bloc (`- x`), fluide (`[a, b]`) ou scalaire seul. */
function entryAuthors(entry: FmEntry): string[] {
  const inline = KEY_LINE_RE.exec(entry.lines[0] ?? '')?.[2] ?? '';
  const inlineTrimmed = inline.trim();
  if (inlineTrimmed.startsWith('[')) return splitFlowList(inlineTrimmed);
  if (inlineTrimmed !== '') return [unquote(inlineTrimmed)];
  const authors: string[] = [];
  for (const line of entry.lines.slice(1)) {
    const item = LIST_ITEM_RE.exec(line);
    if (item) {
      const value = unquote(item[1] ?? '');
      if (value !== '') authors.push(value);
    }
  }
  return authors;
}

function entryBool(entry: FmEntry): boolean {
  const value = entryScalar(entry).toLowerCase();
  return value === 'true' || value === 'yes' || value === 'on';
}

function entryInt(entry: FmEntry): string {
  const value = entryScalar(entry);
  return /^\d+$/.test(value) ? value : '';
}

/** Clé YAML → champ du panneau (clés connues ; le reste est conservé brut). */
const KNOWN_KEYS = new Set([
  'title',
  'subtitle',
  'author',
  'date',
  'institution',
  'version',
  'confidentiality',
  'copyright',
  'toc',
  'toc-depth',
  'toc-title',
  'numbersections',
  'secnumdepth',
  'abstract',
  'abstract-title',
  'accent',
  'lang',
  'logo',
  'theme',
  'changelog-title',
]);

/**
 * Projette le frontmatter parsé sur les champs du panneau. Les clés
 * inconnues ne sont pas perdues ici (elles le sont au round-trip :
 * `serializeFrontmatter` les recopie brutes).
 */
export function parseFields(markdown: string): FrontmatterFields {
  const fields = emptyFields();
  const parsed = parseFrontmatter(markdown);
  if (!parsed.hasBlock) return fields;
  for (const entry of parsed.entries) {
    switch (entry.key) {
      case 'title':
        fields.title = entryScalar(entry);
        break;
      case 'subtitle':
        fields.subtitle = entryScalar(entry);
        break;
      case 'author':
        fields.authors = entryAuthors(entry);
        break;
      case 'date':
        fields.date = entryScalar(entry);
        break;
      case 'institution':
        fields.institution = entryScalar(entry);
        break;
      case 'version':
        fields.version = entryScalar(entry);
        break;
      case 'confidentiality':
        fields.confidentiality = entryScalar(entry);
        break;
      case 'copyright':
        fields.copyright = entryScalar(entry);
        break;
      case 'toc':
        fields.toc = entryBool(entry);
        break;
      case 'toc-depth':
        fields.tocDepth = entryInt(entry);
        break;
      case 'toc-title':
        fields.tocTitle = entryScalar(entry);
        break;
      case 'numbersections':
        fields.numberSections = entryBool(entry);
        break;
      case 'secnumdepth':
        fields.secnumDepth = entryInt(entry);
        break;
      case 'abstract':
        fields.abstract = entryScalar(entry);
        break;
      case 'abstract-title':
        fields.abstractTitle = entryScalar(entry);
        break;
      case 'accent':
        fields.accent = entryScalar(entry);
        break;
      case 'lang':
        fields.lang = entryScalar(entry);
        break;
      case 'logo':
        fields.logo = entryScalar(entry);
        break;
      case 'theme':
        fields.theme = entryScalar(entry);
        break;
      case 'changelog-title':
        fields.changelogTitle = entryScalar(entry);
        break;
      default:
        break; // clé inconnue : conservée brute par serializeFrontmatter
    }
  }
  return fields;
}

/* ------------------------------------------------------------------ */
/* Sérialisation                                                       */

const YAML_RESERVED = new Set(['true', 'false', 'yes', 'no', 'on', 'off', 'null', '~']);

/**
 *Quote un scalaire YAML : nu si sûri (et non réservé), sinon guillemets
 * simples (backslash littéral) ou doubles (échappements) si nécessaire.
 * `#RRGGBB` et `\today` sont ainsi automatiquement quotés.
 */
export function quoteYaml(value: string): string {
  if (value === '') return "''";
  if (/^[A-Za-z0-9À-ÿ][A-Za-z0-9À-ÿ ._/()-]*$/.test(value) && !YAML_RESERVED.has(value.toLowerCase())) {
    return value;
  }
  if (!value.includes('\\') && !value.includes('\n')) {
    return `'${value.replace(/'/g, "''")}'`;
  }
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')}"`;
}

/** Normalise un accent en `#RRGGBB` (metadata.lua accepte les deux formes). */
function normalizeAccent(value: string): string {
  const bare = value.trim().replace(/^#/, '');
  return /^#?[0-9a-fA-F]{6}$/.test(value.trim()) ? `#${bare.toUpperCase()}` : value.trim();
}

/** Ordre canonique des champs connus (identité → structure → apparence → avancé). */
const CANONICAL_ORDER: Array<{ key: string; field: keyof FrontmatterFields }> = [
  { key: 'title', field: 'title' },
  { key: 'subtitle', field: 'subtitle' },
  { key: 'author', field: 'authors' },
  { key: 'date', field: 'date' },
  { key: 'institution', field: 'institution' },
  { key: 'version', field: 'version' },
  { key: 'confidentiality', field: 'confidentiality' },
  { key: 'copyright', field: 'copyright' },
  { key: 'toc', field: 'toc' },
  { key: 'toc-depth', field: 'tocDepth' },
  { key: 'toc-title', field: 'tocTitle' },
  { key: 'numbersections', field: 'numberSections' },
  { key: 'secnumdepth', field: 'secnumDepth' },
  { key: 'abstract', field: 'abstract' },
  { key: 'abstract-title', field: 'abstractTitle' },
  { key: 'accent', field: 'accent' },
  { key: 'lang', field: 'lang' },
  { key: 'logo', field: 'logo' },
  { key: 'theme', field: 'theme' },
  { key: 'changelog-title', field: 'changelogTitle' },
];

/** Lignes YAML canoniques d'un champ connu (tableau vide si le champ est vidé). */
function fieldLines(key: string, value: unknown): string[] {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter((item) => item !== '');
    if (items.length === 0) return [];
    return [`${key}:`, ...items.map((item) => `  - ${quoteYaml(item)}`)];
  }
  if (typeof value === 'boolean') {
    // Faux → clé retirée (le template pandoc traite l'absence comme faux).
    return value ? [`${key}: true`] : [];
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') return [];
  if (key === 'accent') return [`${key}: ${quoteYaml(normalizeAccent(text))}`];
  if (key === 'toc-depth' || key === 'secnumdepth') {
    return /^\d+$/.test(text) ? [`${key}: ${text}`] : [];
  }
  return [`${key}: ${quoteYaml(text)}`];
}

/**
 * Sérialise le bloc YAML complet à partir des champs du panneau + du
 * markdown courant (pour conserver les clés inconnues et leur ordre).
 *
 * - les clés connues présentes gardent leur position d'origine ;
 * - les clés inconnues sont recopiées lignes brutes (commentaires joints) ;
 * - les champs connus absents du bloc sont ajoutés en ordre canonique ;
 * - `null` si plus rien à écrire (bloc supprimé).
 */
export function serializeFrontmatter(fields: FrontmatterFields, currentMarkdown: string): string | null {
  const parsed = parseFrontmatter(currentMarkdown);
  const valueOf = (field: keyof FrontmatterFields): unknown => fields[field];

  const usedKeys = new Set<string>();
  const out: string[] = [];

  for (const entry of parsed.entries) {
    if (KNOWN_KEYS.has(entry.key)) {
      if (usedKeys.has(entry.key)) continue; // doublon : la première occurrence gagne
      usedKeys.add(entry.key);
      const canonical = CANONICAL_ORDER.find((item) => item.key === entry.key);
      const lines = canonical ? fieldLines(entry.key, valueOf(canonical.field)) : [];
      if (lines.length === 0) continue; // champ vidé → clé retirée
      out.push(...entry.comments, ...lines);
      continue;
    }
    // Clé inconnue : lignes brutes intactes (préserve la mise en forme).
    out.push(...entry.comments, ...entry.lines);
  }

  // Champs connus non présents dans le bloc : ajout en ordre canonique.
  for (const { key, field } of CANONICAL_ORDER) {
    if (usedKeys.has(key)) continue;
    const lines = fieldLines(key, valueOf(field));
    if (lines.length > 0) out.push(...lines);
  }

  out.push(...parsed.trailingComments);

  if (out.length === 0) return null;
  return `---\n${out.join('\n')}\n---`;
}

/* ------------------------------------------------------------------ */
/* Écriture dans le Y.Text (chaîne collaborative)                      */

/**
 * Applique le bloc YAML au document Yjs — opération ATOMIQUE en tête (une
 * transaction Yjs : décalage concurrent avec la frappe géré par Yjs).
 *
 * - `block` construit (`---\n…\n---`) : remplace le bloc existant, ou le
 *   crée en tête si le document n'en a pas ;
 * - `null` : supprime le bloc et le saut de ligne qui le suit.
 */
export function applyFrontmatter(ytext: Y.Text, block: string | null): void {
  const current = ytext.toString();
  const parsed = parseFrontmatter(current);
  const apply = (): void => {
    if (parsed.hasBlock) {
      let end = parsed.blockEnd;
      if (block === null) {
        // Suppression : emporter le saut de ligne suivant (sinon corps orphelin).
        if (current.charAt(end) === '\n') end += 1;
        else if (current.charAt(end) === '\r' && current.charAt(end + 1) === '\n') end += 2;
        ytext.delete(0, end);
        return;
      }
      ytext.delete(0, end);
      ytext.insert(0, block);
      return;
    }
    if (block !== null) ytext.insert(0, `${block}\n`);
  };
  // Transaction atomique (décalage concurrent avec la frappe géré par Yjs) ;
  // Y.Text détaché (tests) : opération directe.
  if (ytext.doc) ytext.doc.transact(apply);
  else apply();
}