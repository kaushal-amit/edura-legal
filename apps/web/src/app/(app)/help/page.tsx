'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, BookOpen, LifeBuoy } from 'lucide-react';
import type { HelpArticleDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { useAssistConfig } from '@/lib/assist-p7';
import { errorMessage } from '@/lib/hooks';
import { Card, EmptyState, ErrorState, PageHeader, Skeleton, buttonVariants } from '@/components/ui';

/** A8 — the help guide: every in-app help article (answers in the "Help guide" mode cite these). */
export default function HelpIndexPage() {
  const t = useTranslations('assistP7.help');
  const tp = useTranslations('p11.support'); // Phase 11 — B3
  const cfg = useAssistConfig();
  const on = Boolean(cfg.data?.features.help);
  const articles = useQuery({ queryKey: ['help-articles'], queryFn: () => api.get<HelpArticleDTO[]>('/assist-p7/help'), enabled: on });
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')}
        actions={<Link href="/support" className={buttonVariants({ variant: 'secondary' })}><LifeBuoy className="h-4 w-4" />{tp('nav')}</Link>} />
      <div className="w-full max-w-[1040px] px-4 py-6 sm:px-8 sm:py-8">
        {cfg.data && !on && <EmptyState icon={<LifeBuoy />} title={t('disabled')} />}
        {(cfg.isLoading || articles.isLoading) && (
          <div className="grid gap-3 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-lg" />)}</div>
        )}
        {articles.isError && <ErrorState title={t('loadError')} description={errorMessage(articles.error)} onRetry={() => articles.refetch()} />}
        {articles.data?.length === 0 && <EmptyState icon={<BookOpen />} title={t('notFound')} />}
        {articles.data && articles.data.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {articles.data.map((a) => (
              <Link key={a.slug} href={`/help/${a.slug}`} className="group rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <Card interactive className="flex h-full items-start gap-3.5 p-4">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-accent">
                    <BookOpen className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 text-sm font-medium text-fg">{a.title}</span>
                      <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity duration-150 group-hover:opacity-100" aria-hidden />
                    </span>
                    <span className="mt-1 line-clamp-3 block text-ui leading-relaxed text-fg-muted">{a.summary.replace(/\*\*/g, '')}</span>
                  </span>
                </Card>
              </Link>
            ))}
          </div>
        )}
        {on && articles.data && articles.data.length > 0 && (
          <p className="mt-8 flex items-center gap-2 text-xs text-fg-subtle"><LifeBuoy className="h-3.5 w-3.5 shrink-0" /> {t('askHint')}</p>
        )}
      </div>
    </div>
  );
}
