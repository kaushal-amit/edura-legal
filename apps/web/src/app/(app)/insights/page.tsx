'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { InsightsGroupRowDTO, InsightsOverviewDTO, InsightsUserRowDTO, RoiSettings } from '@edura/shared';
import { EmptyState, PageHeader, Select, Skeleton, Button } from '@/components/ui';
import { FeatureBreakdown, UsageTrend } from '@/components/insights/InsightsCharts';
import { MatterCostPanel, ProfileBreakdownPanel, RecommendationsPanel } from '@/components/insights/CostPanels'; // Phase 8 — M
import { AskPanel, GroupsTable, KpiTiles, ModelTable, RoiCard, UsersTable } from '@/components/insights/InsightsPanels';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';

const PERIODS = [7, 30, 90, 365];

export default function InsightsPage() {
  const t = useTranslations('insights.page');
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
        <EmptyState title={t('adminOnly')} description={t('adminOnlyDescription')} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Select aria-label={t('period')} value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-44">
            {PERIODS.map((p) => <option key={p} value={p}>{p === 365 ? t('last12Months') : t('lastDays', { days: p })}</option>)}
          </Select>
        }
      />
      <div className="flex flex-col gap-4 overflow-auto px-8 py-6">
        {overview.isError && (
          <EmptyState
            title={t('loadError')}
            description={errorMessage(overview.error)}
            action={<Button variant="outline" onClick={() => overview.refetch()}>{t('retry')}</Button>}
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

        {/* Phase 8 — M: cost attribution and recommendations */}
        <div className="grid gap-4 xl:grid-cols-2">
          <MatterCostPanel days={days} />
          <ProfileBreakdownPanel days={days} />
        </div>
        <RecommendationsPanel />

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
          <div className="flex min-w-0 flex-col gap-4">
            <section aria-labelledby="members-heading">
              <h2 id="members-heading" className="mb-2 text-[13px] font-medium">{t('members')}</h2>
              <UsersTable rows={users.data} loading={users.isLoading} />
            </section>
            <section aria-labelledby="groups-heading">
              <h2 id="groups-heading" className="mb-2 text-[13px] font-medium">{t('groups')}</h2>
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
