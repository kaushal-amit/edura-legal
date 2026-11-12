'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { EmptyState, PageHeader, PageSkeleton, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { SetsPanel } from '@/components/quality/SetsPanel';

// The runs and dashboard tabs load their code when first opened.
const RunsPanel = dynamic(() => import('@/components/quality/RunsPanel').then((m) => m.RunsPanel), { loading: () => <Skeleton className="h-64 rounded-lg" /> });
const DashboardPanel = dynamic(() => import('@/components/quality/DashboardPanel').then((m) => m.DashboardPanel), {
  loading: () => <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-48 rounded-lg" /><Skeleton className="h-48 rounded-lg" /></div>,
});
import { isAdminRole, useMe } from '@/lib/hooks';

export default function QualityPage() {
  const t = useTranslations('quality.page');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const [tab, setTab] = useState('sets');
  const [selectedRun, setSelectedRun] = useState<string | null>(null);

  if (me.isLoading) return <PageSkeleton variant="cards" />;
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
