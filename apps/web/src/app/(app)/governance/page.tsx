'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState, PageHeader, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { isAdminRole, useMe } from '@/lib/hooks';
import { ClientMattersPanel, ExportsPanel, RetentionPanel } from '@/components/vault-p7/GovernancePanels';

type Tab = 'retention' | 'matters' | 'exports';

/** Phase 7 — C: admin governance page (retention preview, client-matter numbers, exports). Also embeddable as settings tabs. */
export default function GovernancePage() {
  const t = useTranslations('vaultP7.governance');
  const me = useMe();
  const [tab, setTab] = useState<Tab>('retention');
  if (me.isLoading) return <div className="px-4 py-8 sm:px-8"><Skeleton className="h-10 w-64" /></div>;
  if (!isAdminRole(me.data?.role)) return <div className="px-4 py-10 sm:px-8"><EmptyState title="Only workspace admins can open this page." /></div>;
  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} bordered={false}>
        <TabsList>
          <TabsTrigger value="retention">{t('tabRetention')}</TabsTrigger>
          <TabsTrigger value="matters">{t('tabClientMatters')}</TabsTrigger>
          <TabsTrigger value="exports">{t('tabExports')}</TabsTrigger>
        </TabsList>
      </PageHeader>
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-8">
        <div className="max-w-4xl">
          <TabsContent value="retention"><RetentionPanel /></TabsContent>
          <TabsContent value="matters"><ClientMattersPanel /></TabsContent>
          <TabsContent value="exports"><ExportsPanel /></TabsContent>
        </div>
      </div>
    </Tabs>
  );
}
