import { LOCALES, type Locale } from '../enums.js';

// Phase 6 — Multilingual (agent M). Shared locale helpers: answer language, language names, language
// detection for chunks and queries, full-text search configs, legal abbreviations for sentence splitting.

export const FALLBACK_LOCALE: Locale = 'en';

export const LOCALE_NATIVE_NAMES: Record<Locale, string> = {
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  it: 'Italiano',
  pt: 'Português (Brasil)',
};

/** English names, used inside prompts ("Answer in German."). */
export const LOCALE_ENGLISH_NAMES: Record<Locale, string> = {
  en: 'English',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Brazilian Portuguese',
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/**
 * Locale for a request: the user's profile choice, then the cookie (a per-device copy of that choice),
 * then the workspace default, then English. Invalid values are skipped.
 */
export function resolveLocale(input: {
  userLocale?: string | null;
  cookie?: string | null;
  workspaceDefault?: string | null;
}): Locale {
  for (const candidate of [input.userLocale, input.cookie, input.workspaceDefault]) {
    if (isLocale(candidate)) return candidate;
  }
  return FALLBACK_LOCALE;
}

/** Cookie that remembers the UI language on this device (read by the web app's i18n request config). */
export const LOCALE_COOKIE = 'edura_locale';

/**
 * System-prompt line that tells the model which language to answer in. Sources are always quoted verbatim.
 * Example: "Answer in German. Quote sources verbatim in their original language."
 */
export function answerLanguageLine(locale: Locale): string {
  return `Answer in ${LOCALE_ENGLISH_NAMES[locale]}. Quote sources verbatim in their original language.`;
}

// ───────────── language detection (heuristic, no dependency) ─────────────

export type DetectedLanguage = 'en' | 'de' | 'fr' | 'es';

const STOPWORDS: Record<DetectedLanguage, Set<string>> = {
  en: new Set(['the', 'and', 'of', 'shall', 'which', 'with', 'this', 'that', 'by', 'be', 'are', 'not', 'any', 'such', 'party', 'agreement', 'herein', 'thereof', 'to', 'for', 'is', 'or']),
  de: new Set(['der', 'die', 'das', 'und', 'ist', 'nicht', 'mit', 'zu', 'den', 'von', 'des', 'dem', 'sich', 'auf', 'für', 'werden', 'oder', 'eines', 'einer', 'sind', 'gemäß', 'sowie', 'ein', 'eine', 'auch', 'wird']),
  fr: new Set(['le', 'les', 'et', 'est', 'des', 'une', 'pour', 'dans', 'par', 'qui', 'sont', 'aux', 'cette', 'il', 'du', 'ne', 'pas', 'que', 'sur', 'entre', 'au', 'ce', 'doit', 'ou']),
  es: new Set(['el', 'los', 'las', 'y', 'es', 'del', 'para', 'con', 'una', 'por', 'que', 'se', 'un', 'al', 'no', 'sus', 'como', 'debe', 'mediante', 'según', 'o']),
};

/** Characters that are strong signals of one language (each occurrence adds weight). */
const DIACRITIC_WEIGHTS: { lang: DetectedLanguage; re: RegExp; weight: number }[] = [
  { lang: 'de', re: /[äöüßÄÖÜ]/g, weight: 1 },
  { lang: 'fr', re: /[àâçèêëîïôûùœÀÂÇÈÊ]/g, weight: 0.5 },
  { lang: 'es', re: /[ñÑ¿¡]/g, weight: 2 },
];

/**
 * Detects en | de | fr | es from stopwords and diacritics. Returns null when the text is too short or the
 * evidence is weak or tied, so callers store "unknown" and use the 'simple' full-text config.
 */
export function detectLanguage(text: string): DetectedLanguage | null {
  const sample = text.slice(0, 4000);
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 3) return null;
  const scores: Record<DetectedLanguage, number> = { en: 0, de: 0, fr: 0, es: 0 };
  for (const w of words) {
    for (const lang of Object.keys(STOPWORDS) as DetectedLanguage[]) {
      if (STOPWORDS[lang].has(w)) scores[lang] += 1;
    }
  }
  for (const { lang, re, weight } of DIACRITIC_WEIGHTS) {
    const hits = sample.match(re)?.length ?? 0;
    scores[lang] += hits * weight;
  }
  const ranked = (Object.entries(scores) as [DetectedLanguage, number][]).sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  if (!top || top[1] < 3) return null;
  if (second && top[1] < second[1] * 1.5) return null;
  return top[0];
}

// ───────────── full-text search configs ─────────────

export type FtsConfig = 'english' | 'german' | 'french' | 'spanish' | 'simple';

/** Postgres text-search config for a language code. Unknown or other languages use 'simple' (no stemming). */
export function ftsConfigFor(language: string | null | undefined): FtsConfig {
  switch (language) {
    case 'en': return 'english';
    case 'de': return 'german';
    case 'fr': return 'french';
    case 'es': return 'spanish';
    default: return 'simple';
  }
}

// ───────────── legal abbreviations for sentence splitting (packages/ai/src/citations.ts) ─────────────

/** Abbreviations that end with a full stop but do not end a sentence (lower case, no dots). */
export const LEGAL_ABBREVIATIONS: Record<DetectedLanguage, readonly string[]> = {
  en: [],
  de: ['bzw', 'ggf', 'vgl', 'usw', 'inkl', 'einschl', 'hrsg', 'az', 'mio', 'mrd', 'zb', 'dh', 'ua', 'dr', 'prof'],
  fr: ['mme', 'mlle', 'mm', 'notamm', 'boul', 'cie', 'éd', 'ibid'],
  es: ['sr', 'sra', 'srta', 'dra', 'uds', 'excmo', 'ilmo', 'aprox', 'pte', 'ej', 'pág', 'págs'],
};

/** Abbreviations that only count as such before a number ("Nr. 45", "art. 46", "núm. 3"). Lower case. */
export const NUMBERED_LEGAL_ABBREVIATIONS: Record<DetectedLanguage, readonly string[]> = {
  en: [],
  de: ['nr', 'nrn', 'abs', 'art', 'ziff', 'rn', 'kap', 'anl', 'bd', 'lfg', 'gr', 'ust', 'tz'],
  fr: ['art', 'al', 'alin', 'chap', 'p', 'pp', 'réf', 'no', 'n', 'ch', 'sect', 'tit', 'liv'],
  es: ['art', 'arts', 'núm', 'num', 'cap', 'pág', 'págs', 'párr', 'ap', 'lit', 'fol', 'exp', 'ref', 'disp', 'cláus', 'tít'],
};

/**
 * Abbreviation sets for one language (lower case). Use the source text's language, not the union: a union
 * would make English "me." or "ex." stop sentences.
 */
export function legalAbbreviationsFor(lang: string | null | undefined): { abbreviations: Set<string>; numbered: Set<string> } {
  const key = lang === 'de' || lang === 'fr' || lang === 'es' ? lang : null;
  return {
    abbreviations: new Set(key ? LEGAL_ABBREVIATIONS[key].map((a) => a.toLowerCase()) : []),
    numbered: new Set(key ? NUMBERED_LEGAL_ABBREVIATIONS[key].map((a) => a.toLowerCase()) : []),
  };
}

// ───────────── display helpers ─────────────

/** Display name of a language code (ISO 639-1), in the given UI locale. */
export function languageName(code: string | null | undefined, locale: Locale = FALLBACK_LOCALE): string {
  if (!code) return '';
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}
