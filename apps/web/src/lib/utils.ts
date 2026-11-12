import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Phase 9: the design system's own font sizes and shadows (globals.css @theme), so cn() merges them correctly.
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['ui', '2xs'], shadow: ['card', 'raised', 'pop'] } } });

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}

/** The UI language (from <html lang>), so numbers follow the app's language rather than the machine's locale. */
export function appLocale(): string {
  return (typeof document !== 'undefined' && document.documentElement.lang) || 'en';
}
/** Compact number formatter ("3.6M") in the app's language. */
export const compact = { format: (n: number) => new Intl.NumberFormat(appLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n) };
