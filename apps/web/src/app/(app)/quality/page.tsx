'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState, PageHeader, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { DashboardPanel } from '@/components/quality/DashboardPanel';
import { RunsPanel } from '@/components/quality/RunsPanel';
import { SetsPanel } from '@/components/quality/SetsPanel';
import { isAdminRole, useMe } from '@/lib/hooks';

export default function QualityPage() {
  const t = useTranslations('quality.page');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const [tab, setTab] = useState('sets');
  const [selectedRun, setSelectedRun] = useState<string | null>(null);

  if (me.isLoading) {
    return <div className="px-4 py-8 sm:px-8"><Skeleton className="h-8 w-56" /></div>;
  }
  if (!admin) {
    return (
      <div className="px-4 py-10 sm:px-8">
        <EmptyState title={t('adminOnly')} description={t('adminOnlyDescription')} />
      </div>
    );
  }

  return (
    <Tabs value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} bordered={false}>
        <TabsList>
          <TabsTrigger value="sets">{t('tabSets')}</TabsTrigger>
          <TabsTrigger value="runs">{t('tabRuns')}</TabsTrigger>
          <TabsTrigger value="dashboard">{t('tabDashboard')}</TabsTrigger>
        </TabsList>
      </PageHeader>
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-8">
        <TabsContent value="sets">
          <SetsPanel onStarted={(id) => { setSelectedRun(id); setTab('runs'); }} />
        </TabsContent>
        <TabsContent value="runs">
          <RunsPanel selectedId={selectedRun} onSelect={setSelectedRun} />
        </TabsContent>
        <TabsContent value="dashboard">
          <DashboardPanel />
        </TabsContent>
      </div>
    </Tabs>
  );
}
