'use client';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BookOpen } from 'lucide-react';
import type { HelpArticleDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { Markdown } from '@/components/assist/Markdown';
import { Breadcrumbs, EmptyState, Skeleton } from '@/components/ui';

/** A8 — one help article (citations in help-mode answers link here). */
export default function HelpArticlePage() {
  const t = useTranslations('assistP7.help');
  const { slug } = useParams<{ slug: string }>();
  const article = useQuery<HelpArticleDTO, ApiError>({
    queryKey: ['help-article', slug], queryFn: () => api.get<HelpArticleDTO>(`/assist-p7/help/${encodeURIComponent(slug)}`), retry: false,
  });
  return (
    <div className="mx-auto w-full max-w-[720px] px-4 py-6 sm:px-8 sm:py-10">
      <Breadcrumbs items={[{ label: t('title'), href: '/help' }, { label: article.data?.title ?? t('all') }]} className="mb-6" />
      {article.isLoading && (
        <div className="space-y-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-3/4" /></div>
      )}
      {article.isError && <EmptyState icon={<BookOpen />} title={t('notFound')} />}
      {article.data && (
        <article className="[&_.prose-edura]:text-base! [&_.prose-edura]:leading-[1.7]! [&_h1]:mt-0! [&_h1]:text-3xl! [&_h1]:leading-9!">
          <Markdown content={article.data.body ?? ''} citations={[]} onCite={() => undefined} />
        </article>
      )}
    </div>
  );
}
