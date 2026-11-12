'use client';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { LOCALES, LOCALE_NATIVE_NAMES, isLocale } from '@edura/shared';
import { writeLocaleCookie } from '@/i18n/cookie';

/** Native <select>: no extra JS weight, works with a keyboard and screen readers. */
export function LanguageSwitcher() {
  const t = useTranslations('site.footer');
  const locale = useLocale();
  const router = useRouter();
  return (
    <label className="flex items-center gap-2 text-ui text-fg-muted">
      <span>{t('language')}</span>
      <select
        value={locale}
        onChange={(e) => { if (isLocale(e.target.value)) { writeLocaleCookie(e.target.value); router.refresh(); } }}
        className="h-8 rounded-md border border-border-strong bg-surface px-2 text-ui text-fg"
      >
        {LOCALES.map((l) => <option key={l} value={l}>{LOCALE_NATIVE_NAMES[l]}</option>)}
      </select>
    </label>
  );
}
