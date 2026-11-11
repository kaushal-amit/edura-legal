'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import type { HelpArticleDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { Markdown } from '@/components/assist/Markdown';
import { EmptyState, Skeleton } from '@/components/ui';

/** A8 — one help article (citations in help-mode answers link here). */
export default function HelpArticlePage() {
  const t = useTranslations('assistP7.help');
  const { slug } = useParams<{ slug: string }>();
  const article = useQuery<HelpArticleDTO, ApiError>({
    queryKey: ['help-article', slug], queryFn: () => api.get<HelpArticleDTO>(`/assist-p7/help/${encodeURIComponent(slug)}`), retry: false,
  });
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 py-8 sm:px-8">
      <Link href="/help" className="mb-6 inline-flex items-center gap-1.5 text-xs font-medium text-fg-muted hover:text-fg">
        <ArrowLeft className="h-3.5 w-3.5" /> {t('all')}
      </Link>
      {article.isLoading && <div className="space-y-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>}
      {article.isError && <EmptyState title={t('notFound')} />}
      {article.data && (
        <article className="prose-sm">
          <Markdown content={article.data.body ?? ''} citations={[]} onCite={() => undefined} />
        </article>
      )}
    </div>
  );
}
