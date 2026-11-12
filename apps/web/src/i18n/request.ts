import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { FALLBACK_LOCALE, LOCALE_COOKIE, resolveLocale, type Locale } from '@edura/shared';
import { mergeMessages, type Messages } from './messages';

// Phase 6 — Multilingual (agent M). next-intl request config, used without locale-prefixed routes.
// Locale: the `edura_locale` cookie (set from the profile choice, see LocaleSync and LanguageSection), else
// the English fallback. Components pass the user and workspace locales to resolveLocale() when they have them.
// Missing keys fall back to English (mergeMessages), so a partial locale file never shows raw keys.
// Wired by createNextIntlPlugin('./src/i18n/request.ts') in next.config.ts (see the Phase 6 report).

const loaders: Record<Locale, () => Promise<{ default: Messages }>> = {
  en: () => import('../../messages/en.json'),
  de: () => import('../../messages/de.json'),
  fr: () => import('../../messages/fr.json'),
  es: () => import('../../messages/es.json'),
  it: () => import('../../messages/it.json'),
  pt: () => import('../../messages/pt.json'),
};

export async function loadMessages(locale: Locale): Promise<Messages> {
  const base = (await loaders.en()).default;
  if (locale === FALLBACK_LOCALE) return base;
  const localized = (await loaders[locale]()).default;
  return mergeMessages(base, localized);
}

export default getRequestConfig(async () => {
  let cookieValue: string | null = null;
  try {
    cookieValue = (await cookies()).get(LOCALE_COOKIE)?.value ?? null;
  } catch {
    // Outside a request (static render), there is no cookie store: use the fallback.
  }
  const locale = resolveLocale({ cookie: cookieValue });
  return { locale, messages: await loadMessages(locale) };
});
