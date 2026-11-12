'use client';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { InsightsGroupRowDTO, InsightsOverviewDTO, InsightsUserRowDTO, RoiSettings } from '@edura/shared';
import { ErrorState, EmptyState, PageHeader, PageSkeleton, Select, Skeleton } from '@/components/ui';
import { SectionTitle } from '@/components/insights/metrics';
import { FeatureBreakdown, UsageTrend } from '@/components/insights/InsightsCharts';
import { MatterCostPanel, ProfileBreakdownPanel, RecommendationsPanel } from '@/components/insights/CostPanels'; // Phase 8 — M
import { AskPanel, GroupsTable, KpiTiles, ModelTable, RoiCard, UsersTable } from '@/components/insights/InsightsPanels';
import { WhenVisible } from '@/components/common/WhenVisible';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { INSIGHTS_DEFAULT_DAYS, insightsOverviewQuery } from '@/lib/route-queries';
import dynamic from 'next/dynamic';

// Phase 11 — B3: Command Center extras (saved questions, releases) and the report export, loaded after first paint.
const InsightsExtras = dynamic(() => import('@/components/p11/InsightsExtras').then((m) => m.InsightsExtras), {
  loading: () => <div className="grid gap-6 xl:grid-cols-2"><Skeleton className="h-64 rounded-lg" /><Skeleton className="h-64 rounded-lg" /></div>,
});
const InsightsExportMenu = dynamic(() => import('@/components/p11/InsightsExtras').then((m) => m.InsightsExportMenu), {
  loading: () => <Skeleton className="h-8 w-24 rounded-md" />,
});

const PERIODS = [7, 30, 90, 365];

// First load: only what is above the fold is requested at once (the overview for the KPI tiles and feature
// breakdown, and the usage trend). Every panel below mounts when it nears the viewport (WhenVisible), so its requests
// and code do not compete with the first ones. Placeholders keep roughly the panels' heights.
export default function InsightsPage() {
  const t = useTranslations('insights.page');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const [days, setDays] = useState(INSIGHTS_DEFAULT_DAYS);

  const overview = useQuery({ ...insightsOverviewQuery(days), enabled: admin, placeholderData: keepPreviousData });

  if (me.isLoading) return <PageSkeleton variant="detail" />;
  if (!admin) {
    return (
      <div className="px-4 py-10 sm:px-8">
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
          <>
            <Select aria-label={t('period')} value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-44">
              {PERIODS.map((p) => <option key={p} value={p}>{p === 365 ? t('last12Months') : t('lastDays', { days: p })}</option>)}
            </Select>
            <InsightsExportMenu days={days} />
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-8 px-4 py-6 sm:px-8">
        {overview.isError && (
          <ErrorState title={t('loadError')} description={errorMessage(overview.error)} onRetry={() => overview.refetch()} />
        )}

        {overview.isLoading && (
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-[104px] rounded-lg" />)}</div>
        )}
        {overview.data && <KpiTiles overview={overview.data} />}

        <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <UsageTrend days={days} />
          {overview.data ? <FeatureBreakdown overview={overview.data} /> : <Skeleton className="h-64 rounded-lg" />}
        </div>

        {overview.data && (
          <WhenVisible minHeight={420}>
            <RoiSection overview={overview.data} />
          </WhenVisible>
        )}

        {/* Phase 8 — M: cost attribution and recommendations */}
        <WhenVisible minHeight={200}>
          <div className="grid gap-6 xl:grid-cols-2">
            <MatterCostPanel days={days} />
            <ProfileBreakdownPanel days={days} />
          </div>
          <RecommendationsPanel />
        </WhenVisible>

        <WhenVisible minHeight={256}>
          <InsightsExtras days={days} />
        </WhenVisible>

        <WhenVisible minHeight={600}>
          <PeopleSection days={days} overview={overview.data} />
        </WhenVisible>
      </div>
    </div>
  );
}

function RoiSection({ overview }: { overview: InsightsOverviewDTO }) {
  const roi = useQuery({ queryKey: ['insights', 'roi'], queryFn: () => api.get<RoiSettings>('/insights/roi') });
  return <RoiCard settings={roi.data} overview={overview} />;
}

function PeopleSection({ days, overview }: { days: number; overview: InsightsOverviewDTO | undefined }) {
  const t = useTranslations('insights.page');
  const users = useQuery({
    queryKey: ['insights', 'users', days],
    queryFn: () => api.get<InsightsUserRowDTO[]>(`/insights/users?days=${days}`),
    placeholderData: keepPreviousData,
  });
  const groups = useQuery({
    queryKey: ['insights', 'groups', days],
    queryFn: () => api.get<InsightsGroupRowDTO[]>(`/insights/groups?days=${days}`),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
      <div className="flex min-w-0 flex-col gap-8">
        <section aria-labelledby="members-heading">
          <SectionTitle id="members-heading">{t('members')}</SectionTitle>
          <UsersTable rows={users.data} loading={users.isLoading} />
        </section>
        <section aria-labelledby="groups-heading">
          <SectionTitle id="groups-heading">{t('groups')}</SectionTitle>
          <GroupsTable rows={groups.data} loading={groups.isLoading} />
        </section>
        {overview && <ModelTable overview={overview} />}
      </div>
      <AskPanel />
    </div>
  );
}
