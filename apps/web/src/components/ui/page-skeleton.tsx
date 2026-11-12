'use client';
/**
 * Route-level loading skeletons (Phase 10). Each mirrors the real page layout (header, toolbar, content) so the
 * page does not jump when data arrives. Used by `loading.tsx` files and by pages while their first query loads.
 */
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Skeleton } from './controls';

export type PageSkeletonVariant = 'list' | 'cards' | 'detail' | 'table' | 'thread' | 'settings' | 'editor' | 'home';

function Header({ actions = true, tabs = false }: { actions?: boolean; tabs?: boolean }) {
  return (
    <div className="border-b border-border px-4 pb-4 pt-6 sm:px-8 sm:pt-8">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-3">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-8 w-[min(420px,70%)]" />
          <Skeleton className="h-3.5 w-[min(560px,90%)]" />
        </div>
        {actions && (
          <div className="hidden shrink-0 gap-2 sm:flex">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-32" />
          </div>
        )}
      </div>
      {tabs && (
        <div className="mt-5 flex gap-5">
          {[64, 80, 56, 72].map((w, i) => <Skeleton key={i} className="h-4" style={{ width: w }} />)}
        </div>
      )}
    </div>
  );
}

function Toolbar() {
  return (
    <div className="flex items-center gap-2 px-4 py-4 sm:px-8">
      <Skeleton className="h-8 w-full max-w-72" />
      <Skeleton className="hidden h-8 w-28 sm:block" />
      <Skeleton className="ml-auto hidden h-8 w-24 sm:block" />
    </div>
  );
}

function TableRows({ rows = 8 }: { rows?: number }) {
  return (
    <div className="mx-4 overflow-hidden rounded-lg border border-border bg-surface sm:mx-8">
      <div className="flex gap-4 border-b border-border bg-surface-raised px-4 py-3">
        {[160, 120, 90, 80].map((w, i) => <Skeleton key={i} className={cn('h-3', i > 1 && 'hidden md:block')} style={{ width: w }} />)}
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 border-b border-border px-4 py-3.5 last:border-0">
          <Skeleton className="h-4 w-4 shrink-0 rounded" />
          <Skeleton className="h-3.5 flex-1" style={{ maxWidth: `${55 + ((i * 17) % 35)}%` }} />
          <Skeleton className="hidden h-3.5 w-24 md:block" />
          <Skeleton className="hidden h-3.5 w-16 lg:block" />
        </div>
      ))}
    </div>
  );
}

function Cards({ count = 6 }: { count?: number }) {
  return (
    <div className="grid gap-3 px-4 sm:grid-cols-2 sm:px-8 lg:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-3 rounded-lg border border-border bg-surface p-4">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-5/6" />
          <div className="flex justify-between pt-2"><Skeleton className="h-3 w-16" /><Skeleton className="h-7 w-14" /></div>
        </div>
      ))}
    </div>
  );
}

export function PageSkeleton({ variant = 'list', className }: { variant?: PageSkeletonVariant; className?: string }) {
  const t = useTranslations('ui');
  return (
    <div role="status" aria-busy="true" aria-live="polite" className={cn('anim-fade-in flex min-h-0 flex-1 flex-col', className)}>
      <span className="sr-only">{t('loading')}</span>
      {variant === 'home' && (
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-4 px-4 pt-16 sm:pt-24">
          <Skeleton className="h-10 w-[min(420px,80%)]" />
          <Skeleton className="h-4 w-[min(360px,70%)]" />
          <Skeleton className="mt-6 h-32 w-full rounded-xl" />
          <div className="flex flex-wrap justify-center gap-2">{[110, 130, 120, 100].map((w, i) => <Skeleton key={i} className="h-8 rounded-full" style={{ width: w }} />)}</div>
        </div>
      )}
      {variant === 'list' && (<><Header /><Toolbar /><TableRows /></>)}
      {variant === 'table' && (<><Header tabs /><Toolbar /><TableRows rows={10} /></>)}
      {variant === 'cards' && (<><Header /><Toolbar /><Cards /></>)}
      {variant === 'detail' && (
        <>
          <Header tabs />
          <div className="grid gap-6 px-4 py-6 sm:px-8 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-4">
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-5 w-1/3" />
              {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${70 + ((i * 13) % 30)}%` }} />)}
            </div>
            <div className="hidden space-y-3 lg:block">
              <Skeleton className="h-40 w-full rounded-lg" />
              <Skeleton className="h-28 w-full rounded-lg" />
            </div>
          </div>
        </>
      )}
      {variant === 'thread' && (
        <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8">
          <div className="ml-auto w-2/3 space-y-2 rounded-xl bg-surface-2 p-4"><Skeleton className="h-3.5 w-full" /><Skeleton className="h-3.5 w-1/2" /></div>
          <div className="space-y-3">
            {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${60 + ((i * 23) % 40)}%` }} />)}
          </div>
        </div>
      )}
      {variant === 'settings' && (
        <div className="flex min-h-0 flex-1">
          <div className="hidden w-60 shrink-0 space-y-2 border-r border-border p-5 md:block">
            {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="h-6 w-full" />)}
          </div>
          <div className="w-full max-w-[880px] space-y-4 px-4 py-8 sm:px-8">
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-3.5 w-80 max-w-full" />
            <Skeleton className="h-40 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
          </div>
        </div>
      )}
      {variant === 'editor' && (
        <>
          <div className="flex items-center gap-3 border-b border-border px-4 py-3"><Skeleton className="h-6 w-64" /><Skeleton className="ml-auto h-8 w-24" /></div>
          <div className="flex-1 bg-surface-sunken p-4 sm:p-6">
            <div className="mx-auto max-w-[820px] space-y-3 rounded-lg border border-border bg-surface p-8 sm:p-12">
              {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${65 + ((i * 19) % 35)}%` }} />)}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
