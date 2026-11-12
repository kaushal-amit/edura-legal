'use client';
// Phase 11 — B3: the support operator queue (every workspace's requests). Only for SUPPORT_OPERATOR_EMAILS.
import { useTranslations } from 'next-intl';
import { Headset } from 'lucide-react';
import { EmptyState, PageHeader, PageSkeleton } from '@/components/ui';
import { SupportList } from '@/components/p11/SupportRequests';
import { useSupportOverview } from '@/components/p11/SupportOverview';

export default function SupportOperatorPage() {
  const t = useTranslations('p11.support.operator');
  const overview = useSupportOverview();
  if (overview.isLoading) return <PageSkeleton variant="list" />;
  if (!overview.data?.operator) {
    return <div className="px-4 py-10 sm:px-8"><EmptyState icon={<Headset />} title={t('notOperator')} description={t('notOperatorDescription')} /></div>;
  }
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-8">
        <SupportList scope="operator" operator />
      </div>
    </div>
  );
}
