'use client';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/ui';
import { RecyclePanel } from '@/components/vault-p7/RecyclePanel';

export default function RecycleBinPage() {
  const t = useTranslations('vaultP7.recycle');
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        actions={<Link href="/vault" className="inline-flex items-center gap-1 text-sm text-fg-muted hover:text-fg"><ChevronLeft className="h-4 w-4" />{t('back')}</Link>}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8"><RecyclePanel /></div>
    </div>
  );
}
