'use client';
// Phase 14 — M: shown while the person works "in" a matter (new work is linked to it). Small: loaded on every page.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Briefcase, X } from 'lucide-react';
import { getMatterContext, MATTER_CONTEXT_EVENT, setMatterContext, type MatterContext } from '@/lib/matter-context';

/** While working in a matter, a small bar says so: new work is linked to it. */
export function MatterContextBanner() {
  const t = useTranslations('matterHubP14');
  const [ctx, setCtx] = useState<MatterContext | null>(null);
  useEffect(() => {
    const read = () => setCtx(getMatterContext());
    read();
    window.addEventListener(MATTER_CONTEXT_EVENT, read);
    return () => window.removeEventListener(MATTER_CONTEXT_EVENT, read);
  }, []);
  if (!ctx) return null;
  return (
    <div role="status" className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-xs shadow-lg md:bottom-4">
      <Briefcase className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
      <span className="truncate">{t('contextBanner', { name: ctx.name })}</span>
      <Link href={`/matters/${ctx.id}`} className="shrink-0 font-medium text-accent hover:underline">{t('backToMatter')}</Link>
      <button type="button" className="shrink-0 rounded-full p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={t('stopContext')} title={t('stopContext')} onClick={() => setMatterContext(null)}>
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
