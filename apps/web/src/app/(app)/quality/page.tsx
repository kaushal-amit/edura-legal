'use client';
import { useState } from 'react';
import { EmptyState, PageHeader, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { DashboardPanel } from '@/components/quality/DashboardPanel';
import { RunsPanel } from '@/components/quality/RunsPanel';
import { SetsPanel } from '@/components/quality/SetsPanel';
import { isAdminRole, useMe } from '@/lib/hooks';

export default function QualityPage() {
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const [tab, setTab] = useState('sets');
  const [selectedRun, setSelectedRun] = useState<string | null>(null);

  if (me.isLoading) {
    return <div className="px-8 py-8"><Skeleton className="h-8 w-56" /></div>;
  }
  if (!admin) {
    return (
      <div className="px-8 py-10">
        <EmptyState title="Quality is for workspace admins" description="Ask an owner or admin to run evaluations or review the dashboard." />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title="Quality" subtitle="Golden sets, evaluation runs and the judge. Visible to owners and admins only." />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-6">
            <TabsTrigger value="sets">Sets</TabsTrigger>
            <TabsTrigger value="runs">Runs</TabsTrigger>
            <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          </TabsList>
          <TabsContent value="sets">
            <SetsPanel onStarted={(id) => { setSelectedRun(id); setTab('runs'); }} />
          </TabsContent>
          <TabsContent value="runs">
            <RunsPanel selectedId={selectedRun} onSelect={setSelectedRun} />
          </TabsContent>
          <TabsContent value="dashboard">
            <DashboardPanel />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
