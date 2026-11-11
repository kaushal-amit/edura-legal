/**
 * Pure comparison helpers for the golden sets. Deterministic: no model calls, no I/O.
 */

/** Lower-case, unify dashes and spaces, drop thousands commas. Used for "does the answer state this fact" checks. */
export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‐-―]/g, '-')
    .replace(/[  ]/g, ' ')
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/[“”"'‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when `fact` appears in `text` after normalisation. */
export function containsFact(text: string, fact: string): boolean {
  const f = normalizeText(fact);
  return f.length > 0 && normalizeText(text).includes(f);
}

/** A quote is exact when it is a verbatim substring of the document text (after whitespace is kept as-is). */
export function quoteIsExact(fullText: string, quote: string): boolean {
  if (!quote) return false;
  return fullText.includes(quote);
}

/** Grid values: strip everything but letters and digits so "USD 98,000" equals "USD98000". */
function looseKey(s: string): string {
  return normalizeText(s).replace(/[^a-z0-9]+/g, '');
}

/**
 * Does an extracted cell value match the expected value?
 * - both empty: match; only one empty: no match.
 * - yes_no, date, number, currency, classification: equal after loose normalisation.
 * - text and list: the expected value must appear in the actual value (the model may add context).
 */
export function valuesMatch(type: string, actual: string | null | undefined, expected: string | null | undefined): boolean {
  const a = actual ?? null;
  const e = expected ?? null;
  if (e === null) return a === null;
  if (a === null) return false;
  const ka = looseKey(a);
  const ke = looseKey(e);
  if (!ke) return !ka;
  if (type === 'text' || type === 'list') return ka.includes(ke);
  return ka === ke;
}

/** Labels and categories: exact, case-insensitive match. */
export function labelMatches(actual: string | null | undefined, expected: string): boolean {
  return (actual ?? '').trim().toLowerCase() === expected.trim().toLowerCase();
}

/** Mean of the non-null values, or null when there are none. */
export function meanOf(values: (number | null | undefined)[]): number | null {
  const xs = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Round to 4 decimals for storage and display. */
export function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
