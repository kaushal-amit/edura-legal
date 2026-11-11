'use client';
// Phase 6 — Multilingual (agent M). Client-side locale cookie helpers. Storage is a per-device copy of the
// profile choice; every access is guarded because cookies can be blocked.
import { LOCALE_COOKIE, isLocale, type Locale } from '@edura/shared';

export function readLocaleCookie(): Locale | null {
  try {
    const m = document.cookie.match(new RegExp('(?:^|; )' + LOCALE_COOKIE + '=([^;]*)'));
    const value = m ? decodeURIComponent(m[1]!) : null;
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeLocaleCookie(locale: Locale): void {
  try {
    // One year, first-party, lax. Not sensitive: it only selects the UI and answer language.
    document.cookie = `${LOCALE_COOKIE}=${encodeURIComponent(locale)}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // Cookies unavailable: the profile choice still applies after the next sign-in.
  }
}
