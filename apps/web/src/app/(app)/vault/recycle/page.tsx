'use client';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/ui';
import { RecyclePanel } from '@/components/vault-p7/RecyclePanel';

export default function RecycleBinPage() {
  const t = useTranslations('vaultP7.recycle');
  const tv = useTranslations('vault');
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <PageHeader breadcrumb={[{ label: tv('title'), href: '/vault' }, { label: t('title') }]} title={t('title')} />
      <div className="flex-1 px-4 py-6 sm:px-8"><RecyclePanel /></div>
    </div>
  );
}
