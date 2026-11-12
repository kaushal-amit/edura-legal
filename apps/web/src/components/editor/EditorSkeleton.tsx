'use client';
import { useTranslations } from 'next-intl';
import { Skeleton } from '@/components/ui';

/** Placeholder shaped like the collaborative editor (toolbar, page, side panel) while its code and data load. */
export function EditorSkeleton() {
  const t = useTranslations('ui');
  return (
    <div role="status" aria-busy="true" className="flex min-h-0 flex-1">
      <span className="sr-only">{t('loading')}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5 border-b border-border bg-surface px-3 py-2">
          {Array.from({ length: 9 }, (_, i) => <Skeleton key={i} className={i > 4 ? 'hidden h-7 w-7 sm:block' : 'h-7 w-7'} />)}
          <Skeleton className="ml-auto h-7 w-20" />
          <Skeleton className="h-6 w-6 rounded-full" />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden bg-surface-sunken px-3 py-6 sm:px-6 sm:py-8">
          <div className="mx-auto max-w-[820px] space-y-3 rounded-md border border-border bg-surface px-6 py-10 shadow-card sm:px-16 sm:py-14">
            <Skeleton className="mb-6 h-6 w-1/2" />
            {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${65 + ((i * 19) % 35)}%` }} />)}
          </div>
        </div>
      </div>
      <div className="hidden w-80 shrink-0 space-y-3 border-l border-border bg-surface-raised p-3 lg:block">
        <div className="flex gap-4 pb-2">{[70, 80, 56].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: w }} />)}</div>
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-20 w-full rounded-lg" />
      </div>
    </div>
  );
}
