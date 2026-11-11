/**
 * Date normalisation for chronology facts. Pure functions (unit-tested).
 * A fact keeps the date as the source states it (`dateText`) plus a sortable `dateStart` and its precision.
 */
import type { ChronologyDatePrecision } from '@edura/shared';

export interface NormalizedChronologyDate {
  /** Start of the period (UTC midnight), null when undated. */
  dateStart: Date | null;
  precision: ChronologyDatePrecision;
  /** 'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY' | null */
  iso: string | null;
}

const UNDATED: NormalizedChronologyDate = { dateStart: null, precision: 'unknown', iso: null };
const MIN_YEAR = 1800;
const MAX_YEAR = 2200;

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Normalise a model- or user-given ISO date. The format decides the precision ('2024-03' is a month),
 * except that a coarser stated precision wins ('2024-03-01' with precision 'month' is March 2024).
 * Invalid or out-of-range dates are treated as undated.
 */
export function normalizeChronologyDate(dateIso: string | null | undefined, precision?: string | null): NormalizedChronologyDate {
  const s = (dateIso ?? '').trim();
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(s);
  if (!m) return UNDATED;
  const year = Number(m[1]);
  if (year < MIN_YEAR || year > MAX_YEAR) return UNDATED;
  let month = m[2] ? Number(m[2]) : null;
  let day = m[3] ? Number(m[3]) : null;
  if (month !== null && (month < 1 || month > 12)) return UNDATED;
  if (day !== null && (day < 1 || day > daysIn(year, month!))) return UNDATED;
  let p: ChronologyDatePrecision = day !== null ? 'day' : month !== null ? 'month' : 'year';
  if (precision === 'year') p = 'year';
  else if (precision === 'month' && p === 'day') p = 'month';
  if (p === 'year') { month = null; day = null; }
  if (p === 'month') day = null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const iso = p === 'day' ? `${year}-${pad(month!)}-${pad(day!)}` : p === 'month' ? `${year}-${pad(month!)}` : String(year);
  return { dateStart: new Date(Date.UTC(year, (month ?? 1) - 1, day ?? 1)), precision: p, iso };
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_RE = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const YEAR_RE = '((?:18|19|20|21)\\d{2})';

export interface DetectedDate { text: string; index: number; iso: string; precision: ChronologyDatePrecision }

/**
 * Finds the first explicit date in a sentence (used by the mock extractor and to check model dates).
 * Recognises ISO dates, "12 March 2024", "March 12, 2024", "March 2024" and "in 2024".
 * Numeric dates like 03/04/2024 are ambiguous (day/month order) and are not recognised.
 */
export function detectChronologyDate(text: string): DetectedDate | null {
  const candidates: DetectedDate[] = [];
  const push = (m: RegExpExecArray | null, iso: string | null, precision: ChronologyDatePrecision) => {
    if (!m || !iso) return;
    const n = normalizeChronologyDate(iso, precision);
    if (n.iso) candidates.push({ text: m[0].trim(), index: m.index, iso: n.iso, precision: n.precision });
  };
  const monthNum = (s: string) => MONTHS[s.toLowerCase().replace(/\.$/, '')] ?? null;
  const pad = (n: number | string) => String(n).padStart(2, '0');

  let m = new RegExp(`\\b${YEAR_RE}-(\\d{2})-(\\d{2})\\b`).exec(text);
  push(m, m ? `${m[1]}-${m[2]}-${m[3]}` : null, 'day');
  m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE},?\\s+${YEAR_RE}\\b`, 'i').exec(text);
  if (m) { const mo = monthNum(m[2]!); push(m, mo ? `${m[3]}-${pad(mo)}-${pad(m[1]!)}` : null, 'day'); }
  m = new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+${YEAR_RE}\\b`, 'i').exec(text);
  if (m) { const mo = monthNum(m[1]!); push(m, mo ? `${m[3]}-${pad(mo)}-${pad(m[2]!)}` : null, 'day'); }
  if (!candidates.length) {
    m = new RegExp(`\\b(?:(?:early|mid|late)[- ])?${MONTH_RE}\\s+${YEAR_RE}\\b`, 'i').exec(text);
    if (m) { const mo = monthNum(m[1]!); push(m, mo ? `${m[2]}-${pad(mo)}` : null, 'month'); }
  }
  if (!candidates.length) {
    m = new RegExp(`\\b(?:in|during|by|since|throughout|early|late|mid-?)\\s+${YEAR_RE}\\b`, 'i').exec(text);
    push(m, m ? m[1]! : null, 'year');
  }
  if (!candidates.length) return null;
  return candidates.sort((a, b) => a.index - b.index)[0]!;
}

/** True when two normalised dates denote the same period at the coarser of their precisions. */
export function sameChronologyPeriod(a: { iso: string | null }, b: { iso: string | null }): boolean {
  if (!a.iso || !b.iso) return false;
  const len = Math.min(a.iso.length, b.iso.length);
  return a.iso.slice(0, len) === b.iso.slice(0, len);
}
