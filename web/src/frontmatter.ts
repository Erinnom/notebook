/**
 * Frontmatter YAML du document — les PARAMÈTRES vivent hors du texte.
 *
 * Source des variables du template PDF (contrat render-job.md §6 : clés
 * consommées par `worker/filters/metadata.lua` + le template du thème ;
 * registre de thèmes `worker/style/themes/<slug>/`, clé `theme:`).
 *
 * Contrats de cette implémentation :
 * - les paramètres sont stockés dans une Y.Map SÉPARÉE (`meta`, clé
 *   `yaml`) : le bloc YAML interne SANS délimiteurs `---`. Le Y.Text de
 *   l'éditeur ne porte plus que le CORPS (« je ne veux plus avoir les
 *   paramètres du document dans le code, tout est géré dans le nouveau
 *   volet ») ;
 * - le markdown envoyé au rendu (aperçu rapide + fidèle) est COMPOSÉ :
 *   `composeMarkdown` remet le bloc `---\n…\n---\n` en tête — le
 *   server/worker ne changent pas, ils reçoivent toujours un markdown
 *   comportant le frontmatter en tête ;
 * - le panneau « En-tête YAML » n'expose QUE des champs fixes (aucune clé
 *   libre : « seulement les champs à remplir, rien à rajouter ») ;
 * - les clés inconnues du bloc sont CONSERVÉES intactes au round-trip
 *   (lignes brutes conservées, commentaires joints à leur entrée) ;
 * - un champ vidé au moment de l'application retire la clé du YAML ;
 * - l'écriture passe par la Y.Map (`applyYaml`) — opération atomique sur
 *   la map, jamais sur le texte de l'éditeur ;
 * - les documents hérités (bloc `---` encore dans le Y.Text, meta vide)
 *   sont migrés à l'ouverture (`migrateFrontmatter`, transaction unique).
 *
 * Parseur YAML volontairement minimal (scalaires + listes d'auteurs +
 * booléens) : le contrat n'impose qu'un sous-ensemble, et pandoc reparse le
 * bloc à l'enqueue du rendu — ce module ne fait que lire/écrire fidèlement.
 */

import type * as Y from 'yjs';

import { META_MAP_KEY } from './collab/ydoc';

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
  titlepage: boolean;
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
  logoHeader: string;
  theme: string;
  // Avancé
  changelogTitle: string;
  /** Journal des modifications (clé `changelog` du template PDF). */
  changelog: ChangelogEntry[];
}

/**
 * Une entrée du journal des modifications — consommée par le template PDF
 * (`worker/style/themes/<slug>/template.latex` : `$for(changelog)$
 * \tplChangelogRow{$changelog.version$}{$changelog.date$}{$changelog.author$}
 * {$changelog.changes$}`). Sérialisée en liste YAML de blocs :
 *
 *     changelog:
 *       - version: '1.0'
 *         date: '2026-12-20'
 *         author: 'Alice'
 *         changes: 'Première version'
 */
export interface ChangelogEntry {
  version: string;
  date: string;
  author: string;
  changes: string;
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
    titlepage: false,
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
    logoHeader: '',
    theme: '',
    changelogTitle: '',
    changelog: [],
  };
}

/**
 * Valeurs par défaut des en-têtes YAML — miroir des valeurs EFFECTIVES du
 * template `worker/style/themes/default/template.latex` (vendoré, commit
 * df035dec). Chaque valeur est commentée de sa source dans le template :
 *
 * - `date: '\today'` ← template L164 : `\date{$if(date)$$date$$else$\today$endif$}`
 *   — sans `date`, le template utilise `\today` (metadata.lua le reconstitue
 *   en commande LaTeX ; le PDF porte la date du jour).
 * - `numbersections: true` ← L103-107 : `$if(numbersections)$
 *   \setcounter{secnumdepth}{…}` — la numérotation des sections est le
 *   comportement attendu du template (le `$else$` retire la numérotation).
 * - `secnumdepth: '3'` ← L104 : `\setcounter{secnumdepth}{$if(secnumdepth)$$secnumdepth$$else$3$endif$}`
 *   — profondeur 3 par défaut quand `secnumdepth` est absent.
 * - `toc: true` ← L182-190 : `$if(toc)$ … \tableofcontents` — sommaire.
 * - `toc-depth: '3'` ← L184-186 : `$if(toc-depth)$ \setcounter{tocdepth}{$toc-depth$}`
 *   — profondeur alignée sur `secnumdepth` (3).
 * - `toc-title: 'Sommaire'` ← L108-110 : `$if(toc-title)$
 *   \renewcommand*\contentsname{$toc-title$}` — le nom français du sommaire.
 * - `lang: 'fr'` ← L142-157 : `$if(lang)$ babel french` — babel/pandoc
 *   dérivent le reste (babel-lang, shorthands…).
 *
 * Titre, sous-titre, auteur(s), institution, version, confidentialité,
 * copyright, abstract, accent, logo, logo-header, thème, changelog :
 * RESTENT VIDES — le
 * template les affiche vides (`\title{$title$}`, `\author{$for(author)…}`) ;
 * l'accent retombe sur la palette du thème et le thème sur `default`
 * (clé `theme:` hors allowlist → repli côté worker).
 *
 * `titlepage` : FALSE par défaut (valeur de `emptyFields`) — le template
 * (template.latex L171 : `$if(titlepage)$ \tplMakeCover{…}`) ne produit de
 * page de garde QUE si la clé est vraie ; l'utilisateur l'active dans le
 * groupe « Structure » du panneau (« Page de garde »).
 */
export const DEFAULT_YAML_FIELDS: FrontmatterFields = {
  ...emptyFields(),
  // L164 : `\date{$if(date)$$date$$else$\today$endif$}`.
  date: '\\today',
  // L182-190 : `$if(toc)$ \tableofcontents`.
  toc: true,
  // L184-186 : `$if(toc-depth)$ \setcounter{tocdepth}{$toc-depth$}`.
  tocDepth: '3',
  // L108-110 : `$if(toc-title)$ \renewcommand*\contentsname{$toc-title$}`.
  tocTitle: 'Sommaire',
  // L103-107 : `$if(numbersections)$ \setcounter{secnumdepth}{…}`.
  numberSections: true,
  // L104 : `…$$secnumdepth$$else$3$endif$}`.
  secnumDepth: '3',
  // L142-157 : `$if(lang)$ babel` (fr → babel-french).
  lang: 'fr',
};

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
  /** Offset juste après la ligne d'ouverture `---` (saut de ligne compris). */
  openEnd: number;
  /** Offset de début de la ligne fermante `---`. */
  closeStart: number;
  /** Offset juste après la ligne fermante `---` (avant le saut de ligne suivant). */
  blockEnd: number;
  entries: FmEntry[];
  /** Commentaires en fin de bloc (après la dernière entrée). */
  trailingComments: string[];
}

const BLOCK_START_RE = /^---[ \t]*\r?\n/;
// `\r?` : lignes fermantes en CRLF (les lignes viennent d'un split('\n'),
// donc une ligne CRLF se termine par `\r`).
const BLOCK_END_LINE_RE = /^---[ \t]*\r?$/;
const KEY_LINE_RE = /^([A-Za-z0-9_.-]+):(?:[ \t]|$)(.*)$/;
const LIST_ITEM_RE = /^\s*-\s*(.*)$/;

/**
 * Parse le bloc `---` initial (celui que pandoc traite en YAML metadata).
 * Un `---` non fermé (ou en corps de document) n'est PAS un frontmatter.
 */
export function parseFrontmatter(text: string): ParsedFrontmatter {
  const empty: ParsedFrontmatter = {
    hasBlock: false,
    openEnd: 0,
    closeStart: 0,
    blockEnd: 0,
    entries: [],
    trailingComments: [],
  };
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

  const openEnd = lines[1]!.start;
  const closeStart = lines[closeIndex]!.start;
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

  return { hasBlock: true, openEnd, closeStart, blockEnd, entries, trailingComments };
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

/** Affecte une sous-clé d'entrée du journal (inconnue : ignorée). */
function applyChangelogSub(entry: ChangelogEntry, key: string, value: string): void {
  switch (key) {
    case 'version':
      entry.version = value;
      break;
    case 'date':
      entry.date = value;
      break;
    case 'author':
      entry.author = value;
      break;
    case 'changes':
      entry.changes = value;
      break;
    default:
      break;
  }
}

/**
 * Journal des modifications (clé `changelog`) : liste de blocs
 * `- version: …` avec sous-clés indentées (`date`, `author`, `changes`).
 * La forme FLUIDE `changelog: [{…}]` n'est pas gérée — rare, produite par
 * des outils externes ; au round-trip la clé serait réécrite en forme bloc
 * (vide si rien de structurable). Les sous-clés inconnues d'une entrée sont
 * perdues (les clés RACINE inconnues, elles, sont conservées brutes).
 */
function entryChangelog(entry: FmEntry): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let current: ChangelogEntry | null = null;
  const commit = (): void => {
    // Entrée entièrement vide : retirée (jamais sérialisée).
    if (current && (current.version || current.date || current.author || current.changes)) {
      entries.push(current);
    }
    current = null;
  };
  for (const line of entry.lines.slice(1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const item = LIST_ITEM_RE.exec(line);
    if (item) {
      commit();
      current = { version: '', date: '', author: '', changes: '' };
      const kv = KEY_LINE_RE.exec(item[1] ?? '');
      if (kv) applyChangelogSub(current, kv[1]!, unquote(kv[2] ?? ''));
      continue;
    }
    // Sous-clé indentée rattachée à l'entrée en cours.
    const kv = KEY_LINE_RE.exec(line.trim());
    if (kv && current) applyChangelogSub(current, kv[1]!, unquote(kv[2] ?? ''));
  }
  commit();
  return entries;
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
  'titlepage',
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
  'logo-header',
  'theme',
  'changelog-title',
  'changelog',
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
      case 'titlepage':
        fields.titlepage = entryBool(entry);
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
      case 'logo-header':
        fields.logoHeader = entryScalar(entry);
        break;
      case 'theme':
        fields.theme = entryScalar(entry);
        break;
      case 'changelog-title':
        fields.changelogTitle = entryScalar(entry);
        break;
      case 'changelog':
        fields.changelog = entryChangelog(entry);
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
 * Quote un scalaire YAML : nu si sûr (et non réservé), sinon guillemets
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

/**
 * Quote TOUJOURS un scalaire YAML (guillemets simples, doubles si nécessaire)
 * — utilisé pour les sous-clés du journal : des valeurs comme `1.10` ou
 * `2026-12-20` seraient sinon lues comme float/date par le lecteur YAML de
 * pandoc et altérées au rendu.
 */
function quoteAlways(value: string): string {
  if (!value.includes('\\') && !value.includes('\n')) {
    return `'${value.replace(/'/g, "''")}'`;
  }
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')}"`;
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
  { key: 'titlepage', field: 'titlepage' },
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
  { key: 'logo-header', field: 'logoHeader' },
  { key: 'theme', field: 'theme' },
  { key: 'changelog-title', field: 'changelogTitle' },
  { key: 'changelog', field: 'changelog' },
];

/** Lignes YAML canoniques d'un champ connu (tableau vide si le champ est vidé). */
function fieldLines(key: string, value: unknown): string[] {
  // Journal des modifications : liste de blocs à sous-clés FORCÉMENT quotées
  // (`1.10`, `2026-12-20` sinon lues comme float/date par pandoc). Entrées
  // entièrement vides retirées ; sous-clés vides omises.
  if (key === 'changelog' && Array.isArray(value)) {
    const lines: string[] = [];
    for (const entry of value as ChangelogEntry[]) {
      const sub: string[] = [];
      for (const [subKey, subValue] of [
        ['version', entry.version],
        ['date', entry.date],
        ['author', entry.author],
        ['changes', entry.changes],
      ] as const) {
        if (subValue.trim() !== '') sub.push(`${subKey}: ${quoteAlways(subValue.trim())}`);
      }
      if (sub.length === 0) continue;
      lines.push(`  - ${sub[0]}`);
      for (const rest of sub.slice(1)) lines.push(`    ${rest}`);
    }
    return lines.length === 0 ? [] : ['changelog:', ...lines];
  }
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
 *
 * `currentMarkdown` est un markdown AVEC délimiteurs (le YAML interne de la
 * Y.Map est passé par `wrapBlock` avant d'être donné à cette fonction).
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

/**
 * Entoure un YAML interne des délimiteurs (`---\n…\n---`) — le format que
 * pandoc (et `serializeFrontmatter`) attend. `null` si le YAML est vide.
 * Les lignes vides de bord sont retirées (normalisation idempotente).
 */
export function wrapBlock(yaml: string | null): string | null {
  if (yaml === null) return null;
  const inner = normalizeInner(yaml);
  if (inner === '') return null;
  return `---\n${inner}\n---`;
}

/**
 * Retire les délimiteurs d'un bloc `---\n…\n---` (retourne le YAML interne).
 * Défensif : tout bloc non normalisé est retourné tel quel.
 */
export function unwrapBlock(block: string | null): string | null {
  if (block === null) return null;
  const firstNewline = block.indexOf('\n');
  const lastNewline = block.lastIndexOf('\n');
  if (firstNewline === -1 || lastNewline <= firstNewline) return block === '' ? null : block;
  return block.slice(firstNewline + 1, lastNewline);
}

/**
 * Normalise un YAML interne : fins de ligne CRLF → LF, puis retrait des
 * lignes vides de bord. Utilisé par la migration et `wrapBlock` (le YAML
 * stocké dans la Y.Map est toujours propre, sans `\r` ni bord vide).
 */
function normalizeInner(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n').map((line) => line.replace(/\r$/, ''));
  while (lines.length > 0 && lines[0]!.trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
  return lines.join('\n');
}

/**
 * Sérialise les champs du panneau depuis le YAML interne courant (clé
 * `yaml` de la Y.Map, sans délimiteurs) : mêmes règles que
 * `serializeFrontmatter` (clés inconnues et commentaires conservés, ordre
 * canonique pour les champs absents), retourne le NOUVEAU YAML interne ou
 * `null` si plus rien à écrire (bloc supprimé).
 */
export function serializeYaml(fields: FrontmatterFields, currentYaml: string | null): string | null {
  const block = serializeFrontmatter(fields, wrapBlock(currentYaml) ?? '');
  return unwrapBlock(block);
}

/** Projette le YAML interne (sans délimiteurs) sur les champs du panneau. */
export function parseFieldsFromYaml(yaml: string | null): FrontmatterFields {
  return parseFields(wrapBlock(yaml) ?? '');
}

/* ------------------------------------------------------------------ */
/* Composition du markdown envoyé au rendu                             */

/**
 * Compose le markdown envoyé au rendu (aperçu rapide + fidèle) : le bloc
 * YAML recomposé en tête (`---\n…\n---\n`) si `yaml` non vide, sinon le
 * corps seul. Le server/worker ne changent pas : ils reçoivent toujours un
 * markdown COMPORTANT le frontmatter en tête.
 *
 * Le corps est donné tel quel (la migration retire le bloc hérité ET le
 * saut de ligne qui le suivait ; un corps commençant par `\n` garde sa
 * ligne blanche d'origine — sans effet pour pandoc).
 */
export function composeMarkdown(yaml: string | null, body: string): string {
  const block = wrapBlock(yaml);
  if (block === null) return body;
  return `${block}\n${body}`;
}

/* ------------------------------------------------------------------ */
/* Y.Map « meta » — lecture / écriture / observation                   */

/** Clé interne de la Y.Map `meta` : le bloc YAML SANS délimiteurs. */
export const YAML_META_KEY = 'yaml';

/** Accède à la Y.Map des paramètres d'un Y.Doc (cf. `META_MAP_KEY`). */
export function getMetaMap(ydoc: Y.Doc): Y.Map<unknown> {
  return ydoc.getMap(META_MAP_KEY);
}

/**
 * Lit le YAML interne stocké dans la Y.Map. `null` si absent ou vide
 * (une clé `yaml` blanche équivaut à « aucun paramètre »).
 */
export function readYaml(ymap: Y.Map<unknown>): string | null {
  const value = ymap.get(YAML_META_KEY);
  if (typeof value !== 'string') return null;
  return value.trim() === '' ? null : value;
}

/**
 * Écrit le YAML interne dans la Y.Map — opération ATOMIQUE (transaction
 * unique) : `null` ou vide supprime la clé. Le texte de l'éditeur n'est
 * jamais touché (les paramètres vivent hors du document).
 */
export function applyYaml(ymap: Y.Map<unknown>, yaml: string | null): void {
  const apply = (): void => {
    if (yaml === null || yaml.trim() === '') ymap.delete(YAML_META_KEY);
    else ymap.set(YAML_META_KEY, yaml);
  };
  // Transaction atomique ; Y.Map détachée (tests) : opération directe.
  if (ymap.doc) ymap.doc.transact(apply);
  else apply();
}

/**
 * Efface tous les paramètres en posant une TOMBSTONE : la clé `yaml` existe
 * avec une valeur vide (`readYaml` la lit toujours comme `null`, le rendu ne
 * compose aucun bloc). Distingue « l'utilisateur a vidé tous les champs » de
 * « jamais de paramètres » : `seedDefaultYaml` ne reseme PAS sur une
 * tombstone (cf. brief 2026-12-16 « ne pas re-semcer au reopen »).
 */
export function clearYaml(ymap: Y.Map<unknown>): void {
  const apply = (): void => {
    ymap.set(YAML_META_KEY, '');
  };
  if (ymap.doc) ymap.doc.transact(apply);
  else apply();
}

/**
 * Préremplit la Y.Map `meta` d'un document NEUF avec `DEFAULT_YAML_FIELDS`
 * (valeurs par défaut effectives du template PDF). Ne s'applique QUE si le
 * corps est vide ET qu'aucune clé `yaml` n'existe :
 * - corps non vide OU meta remplie → document existant : JAMAIS écrasé ;
 * - clé `yaml` présente mais vide (tombstone de `clearYaml` : l'utilisateur
 *   a vidé tous les champs du panneau) → pas de re-semence à la réouverture.
 * Écriture atomique (`applyYaml`). Retourne `true` si un préremplissage a
 * eu lieu. Appelé à l'ouverture d'un document, APRÈS l'application de
 * l'état serveur (événement `synced` du provider Hocuspocus) : un document
 * existant a déjà reçu corps/meta non vides et n'est pas semencé.
 */
export function seedDefaultYaml(ytext: Y.Text, ymap: Y.Map<unknown>): boolean {
  if (ytext.toString().trim() !== '') return false;
  if (ymap.has(YAML_META_KEY)) return false;
  const yaml = serializeYaml(DEFAULT_YAML_FIELDS, null);
  if (yaml === null) return false;
  applyYaml(ymap, yaml);
  return true;
}

/**
 * Observe la clé `yaml` de la Y.Map : `listener` est appelé à l'activation
 * avec la valeur courante, puis à chaque changement (pair distant,
 * migration…). Pas de notification si la valeur lue est inchangée.
 * Retourne la fonction de désabonnement.
 */
export function observeYaml(ymap: Y.Map<unknown>, listener: (yaml: string | null) => void): () => void {
  let last: string | null | undefined;
  const emit = (): void => {
    const next = readYaml(ymap);
    if (next === last) return;
    last = next;
    listener(next);
  };
  const observer = (): void => emit();
  ymap.observe(observer);
  emit();
  return () => ymap.unobserve(observer);
}

/**
 * Migration ATOMIQUE d'un document hérité : si le Y.Text commence par un
 * bloc `---` fermé non vide ET que la Y.Map est vide, le bloc interne est
 * copié dans `meta["yaml"]` et le bloc (plus le saut de ligne qui le suit)
 * est retiré du texte — le tout dans une transaction unique. Retourne
 * `true` si une migration a eu lieu.
 *
 * Comportements sûrs, documentés et testés :
 * - meta DÉJÀ remplie + bloc subsistant en tête (pair ancien, migration
 *   partielle) : le bloc du texte est LAISSÉ tel quel — ni copié (pas de
 *   doublon dans la map), ni retiré (on ne se bat pas avec un pair ancien
 *   qui édite la tête du texte). Le rendu compose meta + corps : le bloc
 *   résiduel s'affiche dans le corps jusqu'à suppression manuelle ;
 * - bloc vide (seulement des lignes vides entre les délimiteurs, ex. deux
 *   `---` décoratifs) : laissé dans le texte — rien à migrer, aucune perte
 *   visuelle ;
 * - appel répété (idempotence) : le second appel ne trouve plus de bloc →
 *   `false`, état inchangé.
 */
export function migrateFrontmatter(ytext: Y.Text, ymap: Y.Map<unknown>): boolean {
  const current = ytext.toString();
  const parsed = parseFrontmatter(current);
  if (!parsed.hasBlock) return false;
  // Meta déjà remplie : ne pas doubler ni écraser (cf. commentaire ci-dessus).
  if (readYaml(ymap) !== null) return false;
  const inner = normalizeInner(current.slice(parsed.openEnd, parsed.closeStart));
  if (inner === '') return false; // bloc vide : rien à migrer, on laisse le texte.

  // Fin de la suppression : bloc + saut de ligne qui le suit (symétrique de
  // l'ancien `applyFrontmatter` — sans lui, un corps orphelin en tête).
  let end = parsed.blockEnd;
  if (current.charAt(end) === '\n') end += 1;
  else if (current.charAt(end) === '\r' && current.charAt(end + 1) === '\n') end += 2;

  const apply = (): void => {
    ymap.set(YAML_META_KEY, inner);
    ytext.delete(0, end);
  };
  // Transaction atomique (copie map + suppression texte dans la même
  // transaction → un seul update sync/persisté) ; types détachés (tests) :
  // opérations directes.
  if (ytext.doc) ytext.doc.transact(apply);
  else apply();
  return true;
}