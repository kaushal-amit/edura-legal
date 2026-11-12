'use client';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { PortfolioDTO } from '@edura/shared';
import { ErrorState, PageHeader, Skeleton } from '@/components/ui';
// recharts only loads when the portfolio has data to draw.
const PortfolioView = dynamic(() => import('@/components/contracts/PortfolioView').then((m) => m.PortfolioView), { loading: () => <Skeleton className="h-72 w-full rounded-lg" /> });
import { api } from '@/lib/api';

export default function ContractsPortfolioPage() {
  const t = useTranslations('contracts.portfolioPage');
  const q = useQuery({
    queryKey: ['contracts-portfolio'],
    queryFn: () => api.get<PortfolioDTO>('/contracts/portfolio'),
  });
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: t('contracts'), href: '/contracts' }, { label: t('title') }]}
        title={t('title')}
        subtitle={t('subtitle')}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {q.isLoading && (
          <div className="space-y-4" aria-busy="true">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24 w-full rounded-lg" />)}</div>
            <Skeleton className="h-72 w-full rounded-lg" />
          </div>
        )}
        {q.isError && <ErrorState title={t('loadErrorTitle')} description={t('loadErrorDescription')} onRetry={() => void q.refetch()} />}
        {q.data && <PortfolioView data={q.data} />}
      </div>
    </div>
  );
}
