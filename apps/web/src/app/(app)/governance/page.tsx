'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { PageHeader, Skeleton } from '@/components/ui';
import { isAdminRole, useMe } from '@/lib/hooks';
import { TabBar } from '@/components/vault/shared';
import { ClientMattersPanel, ExportsPanel, RetentionPanel } from '@/components/vault-p7/GovernancePanels';

type Tab = 'retention' | 'matters' | 'exports';

/** Phase 7 — C: admin governance page (retention preview, client-matter numbers, exports). Also embeddable as settings tabs. */
export default function GovernancePage() {
  const t = useTranslations('vaultP7.governance');
  const me = useMe();
  const [tab, setTab] = useState<Tab>('retention');
  if (me.isLoading) return <div className="p-8"><Skeleton className="h-10 w-64" /></div>;
  if (!isAdminRole(me.data?.role)) return <div className="p-8 text-sm text-fg-muted">Only workspace admins can open this page.</div>;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <TabBar<Tab>
        value={tab} onChange={setTab}
        tabs={[{ id: 'retention', label: t('tabRetention') }, { id: 'matters', label: t('tabClientMatters') }, { id: 'exports', label: t('tabExports') }]}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <div className="max-w-4xl">
          {tab === 'retention' ? <RetentionPanel /> : tab === 'matters' ? <ClientMattersPanel /> : <ExportsPanel />}
        </div>
      </div>
    </div>
  );
}
