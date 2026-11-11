'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InsightsGroupRowDTO, InsightsOverviewDTO, InsightsUserRowDTO, RoiSettings } from '@edura/shared';
import { EmptyState, PageHeader, Select, Skeleton, Button } from '@/components/ui';
import { FeatureBreakdown, UsageTrend } from '@/components/insights/InsightsCharts';
import { AskPanel, GroupsTable, KpiTiles, ModelTable, RoiCard, UsersTable } from '@/components/insights/InsightsPanels';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';

const PERIODS = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 365, label: 'Last 12 months' },
];

export default function InsightsPage() {
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const [days, setDays] = useState(30);

  const overview = useQuery({
    queryKey: ['insights', 'overview', days],
    queryFn: () => api.get<InsightsOverviewDTO>(`/insights/overview?days=${days}`),
    enabled: admin,
  });
  const users = useQuery({
    queryKey: ['insights', 'users', days],
    queryFn: () => api.get<InsightsUserRowDTO[]>(`/insights/users?days=${days}`),
    enabled: admin,
  });
  const groups = useQuery({
    queryKey: ['insights', 'groups', days],
    queryFn: () => api.get<InsightsGroupRowDTO[]>(`/insights/groups?days=${days}`),
    enabled: admin,
  });
  const roi = useQuery({
    queryKey: ['insights', 'roi'],
    queryFn: () => api.get<RoiSettings>('/insights/roi'),
    enabled: admin,
  });

  if (me.isLoading) {
    return <div className="px-8 py-8"><Skeleton className="h-8 w-56" /></div>;
  }
  if (!admin) {
    return (
      <div className="px-8 py-10">
        <EmptyState title="Insights is for workspace admins" description="Ask an owner or admin for a usage summary." />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Insights"
        subtitle="Adoption, usage and return on investment for this workspace. Visible to owners and admins only."
        actions={
          <Select aria-label="Period" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-44">
            {PERIODS.map((p) => <option key={p.days} value={p.days}>{p.label}</option>)}
          </Select>
        }
      />
      <div className="flex flex-col gap-4 overflow-auto px-8 py-6">
        {overview.isError && (
          <EmptyState
            title="Insights could not be loaded"
            description={errorMessage(overview.error)}
            action={<Button variant="outline" onClick={() => overview.refetch()}>Retry</Button>}
          />
        )}

        {overview.isLoading && (
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-[92px] rounded-lg" />)}</div>
        )}
        {overview.data && <KpiTiles overview={overview.data} />}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <UsageTrend days={days} />
          {overview.data ? <FeatureBreakdown overview={overview.data} /> : <Skeleton className="h-64 rounded-lg" />}
        </div>

        {overview.data && <RoiCard settings={roi.data} overview={overview.data} />}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
          <div className="flex min-w-0 flex-col gap-4">
            <section aria-labelledby="members-heading">
              <h2 id="members-heading" className="mb-2 text-[13px] font-medium">Members</h2>
              <UsersTable rows={users.data} loading={users.isLoading} />
            </section>
            <section aria-labelledby="groups-heading">
              <h2 id="groups-heading" className="mb-2 text-[13px] font-medium">Groups</h2>
              <GroupsTable rows={groups.data} loading={groups.isLoading} />
            </section>
            {overview.data && <ModelTable overview={overview.data} />}
          </div>
          <AskPanel />
        </div>
      </div>
    </div>
  );
}
