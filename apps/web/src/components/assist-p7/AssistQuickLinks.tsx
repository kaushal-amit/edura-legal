'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Languages, LifeBuoy, PenLine, Search } from 'lucide-react';
import { useAssistConfig } from '@/lib/assist-p7';

/** Phase 7 — A: entry points under the Assist home prompt (each hidden when its feature is off). */
export function AssistQuickLinks() {
  const t = useTranslations('assistP7.home');
  const f = useAssistConfig().data?.features;
  if (!f) return null;
  const link = 'inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted hover:text-fg';
  return (
    <div className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
      {f.global_search && (
        <button type="button" className={link} onClick={() => window.dispatchEvent(new Event('edura:open-search'))}>
          <Search className="h-3.5 w-3.5" /> {t('search')} <kbd className="rounded border border-border px-1 font-sans text-[10px]">Ctrl K</kbd>
        </button>
      )}
      {f.translate && <Link href="/translate" className={link}><Languages className="h-3.5 w-3.5" /> {t('translate')}</Link>}
      {f.writing_styles && <Link href="/assist/styles" className={link}><PenLine className="h-3.5 w-3.5" /> {t('styles')}</Link>}
      {f.help && <Link href="/help" className={link}><LifeBuoy className="h-3.5 w-3.5" /> {t('help')}</Link>}
    </div>
  );
}
