'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ChevronLeft } from 'lucide-react';
import type { PortfolioDTO } from '@edura/shared';
import { Button, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { PortfolioView } from '@/components/contracts/PortfolioView';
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
        title={t('title')}
        subtitle={t('subtitle')}
        actions={<Link href="/contracts"><Button variant="secondary"><ChevronLeft className="h-4 w-4" />{t('contracts')}</Button></Link>}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {q.isLoading && (
          <div className="space-y-4" aria-busy="true">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
            <Skeleton className="h-64 w-full" />
          </div>
        )}
        {q.isError && <EmptyState title={t('loadErrorTitle')} description={t('loadErrorDescription')} action={<Button variant="secondary" onClick={() => void q.refetch()}>{t('retry')}</Button>} />}
        {q.data && <PortfolioView data={q.data} />}
      </div>
    </div>
  );
}
