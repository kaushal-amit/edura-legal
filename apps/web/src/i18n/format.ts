// Phase 6 — Multilingual (agent M). Locale-aware date, number and currency formatting. Pure functions, usable
// from client and server components. Pass the locale from useLocale() (next-intl) or the user's choice.
import { FALLBACK_LOCALE, type Locale } from '@edura/shared';

const BCP47: Record<Locale, string> = { en: 'en-GB', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT', pt: 'pt-BR' };

/** BCP 47 tag for Intl APIs. English uses en-GB (day-month-year, as in legal practice outside the US). */
export function intlLocale(locale: string | null | undefined): string {
  return BCP47[(locale ?? FALLBACK_LOCALE) as Locale] ?? BCP47[FALLBACK_LOCALE];
}

function toDate(value: Date | string | number): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Calendar date, e.g. "11 Nov 2026" (en), "11. Nov. 2026" (de), "11 nov. 2026" (fr), "11 nov 2026" (es). */
export function formatDate(value: Date | string | number, locale: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  const d = toDate(value);
  return d ? new Intl.DateTimeFormat(intlLocale(locale), opts).format(d) : '';
}

/** Date and time, e.g. "11 Nov 2026, 14:05". */
export function formatDateTime(value: Date | string | number, locale: string | null | undefined): string {
  return formatDate(value, locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Locale-aware number, e.g. "1.234,5" (de) or "1 234,5" (fr). */
export function formatNumber(value: number, locale: string | null | undefined, opts?: Intl.NumberFormatOptions): string {
  if (!Number.isFinite(value)) return '';
  return new Intl.NumberFormat(intlLocale(locale), opts).format(value);
}

/** Currency, e.g. "€1,234.50" (en), "1.234,50 €" (de). `currency` is an ISO 4217 code. */
export function formatCurrency(value: number, currency: string, locale: string | null | undefined): string {
  return formatNumber(value, locale, { style: 'currency', currency });
}

/** Percentage from a 0–1 fraction, e.g. "12 %" (fr). */
export function formatPercent(fraction: number, locale: string | null | undefined, digits = 0): string {
  return formatNumber(fraction, locale, { style: 'percent', maximumFractionDigits: digits });
}
