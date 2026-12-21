/**
 * lib/spellcheck.ts — proxy d'orthographe LanguageTool (décision D19).
 *
 * Le server est le SEUL à parler à LanguageTool : le navigateur appelle
 * `/api/spellcheck` (même origine, CSP propre), le server relaie vers
 * `LANGUAGETOOL_URL` sur le réseau interne. En air-gap, l'image LanguageTool
 * est épinglée par digest et le réseau `spellcheck` n'a aucune sortie
 * Internet (docker-compose.yml).
 *
 * Dégradation gracieuse : toute panne (DNS, timeout, HTTP non-2xx, JSON
 * invalide) renvoie `{ available: false, matches: [] }` — l'édition continue,
 * seule la correction est absente. Jamais d'erreur 5xx pour l'utilisateur.
 */

import type { Config } from "../config.js";

/** Une correction potentielle signalée par LanguageTool. */
export interface SpellcheckMatch {
  /** Offset de début dans le texte soumis (offsets JS de LT = same UTF-16). */
  from: number;
  /** Offset de fin (`from + length`). */
  to: number;
  /** Gravité : « error » (orthographe pure) sinon « warning ». */
  severity: "error" | "warning";
  /** Message de LanguageTool (règle + explication). */
  message: string;
  /** Suggestions de remplacement (≤ 5, les plus pertinentes en premier). */
  replacements: string[];
}

export interface SpellcheckResult {
  /** false = LanguageTool injoignable ou réponse invalide (dégradation). */
  available: boolean;
  /** Code de langue effectivement utilisé (écho de LT ou demande). */
  language: string;
  /** Matches triés par position, plafonnés à 200 (payload borné). */
  matches: SpellcheckMatch[];
}

/** Réponse brute de `POST /v2/check` (champs dont on se sert uniquement). */
interface LtMatch {
  offset?: number;
  length?: number;
  message?: string;
  replacements?: Array<{ value?: string }>;
  /** Structure réelle de LT 6.8 (vérifiée empiriquement 2026-12-21) :
   *  `rule: { id, description, issueType, category: { id, name } }`. */
  rule?: {
    id?: string;
    issueType?: string;
    category?: { id?: string };
  };
}

interface LtCheckResponse {
  language?: { code?: string; name?: string };
  matches?: LtMatch[];
}

const MAX_MATCHES = 200;
const MAX_REPLACEMENTS = 5;

/** Règles d'orthographe pure (squiggles rouges). En LT 6.8 l'orthographe
 *  française porte `FR_SPELLING_RULE` avec `issueType: "misspelling"` et
 *  `category: { id: "TYPOS" }` (plus de MORFOLOGIK_* — vérifié empiriquement
 *  2026-12-21) ; on accepte aussi l'ancien MORFOLOGIK_* pour compatibilité.
 *  Le reste (grammaire, style, typographie…) reste un avertissement. */
function isSpellingError(match: LtMatch): boolean {
  const rule = match.rule;
  const id = rule?.id ?? "";
  return (
    rule?.issueType === "misspelling" ||
    rule?.category?.id === "TYPOS" ||
    id.startsWith("MORFOLOGIK")
  );
}

function degraded(language: string): SpellcheckResult {
  return { available: false, language, matches: [] };
}

/**
 * Vérifie l'orthographe d'un texte via LanguageTool. Ne throw JAMAIS :
 * toute défaillance → `available: false` (l'appelant rend une réponse 200).
 *
 * ENCODAGE : `application/x-www-form-urlencoded`, PAS multipart — le HTTPServer
 * embarqué de LanguageTool 6.8 (org.languagetool.server.HTTPServer, pas Tomcat)
 * ne parse pas les parties multipart (« Missing 'text' or 'data' parameter »,
 * vérifié empiriquement avec curl -F ET undici). L'urlencoded est supporté,
 * avec le paramètre `language` (ce build rejette `languageCode` seul —
 * « Missing 'language' parameter ») ; les deux sont envoyés par prudence.
 */
export async function checkSpell(
  config: Config,
  text: string,
  language: string = "fr",
): Promise<SpellcheckResult> {
  const body = new URLSearchParams({
    text,
    language,
    languageCode: language,
    enabledOnly: "false",
  });

  let payload: unknown;
  try {
    const response = await fetch(`${config.LANGUAGETOOL_URL.replace(/\/$/, "")}/v2/check`, {
      method: "POST",
      body,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      signal: AbortSignal.timeout(config.SPELLCHECK_TIMEOUT_MS),
    });
    if (!response.ok) return degraded(language);
    payload = await response.json();
  } catch {
    return degraded(language);
  }

  const data = payload as LtCheckResponse | null;
  if (!data || typeof data !== "object" || !Array.isArray(data.matches)) {
    return degraded(language);
  }

  const matches: SpellcheckMatch[] = [];
  for (const match of data.matches.slice(0, MAX_MATCHES)) {
    const from = match.offset;
    const length = match.length;
    if (typeof from !== "number" || typeof length !== "number" || from < 0 || length <= 0) {
      continue;
    }
    matches.push({
      from,
      to: from + length,
      severity: isSpellingError(match) ? "error" : "warning",
      message: typeof match.message === "string" ? match.message : "Erreur signalée",
      replacements: (match.replacements ?? [])
        .map((replacement) => replacement.value)
        .filter((value): value is string => typeof value === "string" && value.length > 0)
        .slice(0, MAX_REPLACEMENTS),
    });
  }
  matches.sort((a, b) => a.from - b.from);

  return {
    available: true,
    language: data.language?.code ?? language,
    matches,
  };
}