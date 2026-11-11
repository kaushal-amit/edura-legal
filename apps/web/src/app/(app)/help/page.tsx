'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BookOpen, LifeBuoy } from 'lucide-react';
import type { HelpArticleDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { useAssistConfig } from '@/lib/assist-p7';
import { Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';

/** A8 — the help guide: every in-app help article (answers in the "Help guide" mode cite these). */
export default function HelpIndexPage() {
  const t = useTranslations('assistP7.help');
  const cfg = useAssistConfig();
  const on = Boolean(cfg.data?.features.help);
  const articles = useQuery({ queryKey: ['help-articles'], queryFn: () => api.get<HelpArticleDTO[]>('/assist-p7/help'), enabled: on });
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mx-auto w-full max-w-[900px] px-4 py-6 sm:px-8">
        {cfg.data && !on && <EmptyState icon={<LifeBuoy className="h-7 w-7" />} title={t('disabled')} />}
        {(cfg.isLoading || articles.isLoading) && <div className="grid gap-3 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-lg" />)}</div>}
        {articles.isError && <p className="text-sm text-fg-muted">{t('loadError')}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {articles.data?.map((a) => (
            <Link key={a.slug} href={`/help/${a.slug}`} className="group rounded-lg">
              <Card className="flex h-full flex-col gap-1.5 p-4 transition-colors group-hover:border-border-strong">
                <span className="flex items-center gap-2 text-sm font-medium"><BookOpen className="h-4 w-4 text-accent" /> {a.title}</span>
                <span className="line-clamp-3 text-xs leading-relaxed text-fg-muted">{a.summary}</span>
              </Card>
            </Link>
          ))}
        </div>
        {on && <p className="mt-6 text-xs text-fg-subtle">{t('askHint')}</p>}
      </div>
    </div>
  );
}
