'use client';
import { useDeferredValue, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { CalendarClock, Search } from 'lucide-react';
import { OBLIGATION_STATUSES, type Citation, type ObligationDTO, type ObligationStatus } from '@edura/shared';
import { EmptyState, ErrorState, Input, PageHeader, Select, SkeletonRows } from '@/components/ui';
const SourceOverlay = dynamic(() => import('@/components/grid/SourceOverlay').then((m) => m.SourceOverlay));
const ObligationsTable = dynamic(() => import('@/components/contracts/ObligationsTable').then((m) => m.ObligationsTable), { loading: () => <SkeletonRows rows={6} /> });
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function ObligationsRegisterPage() {
  const t = useTranslations('contracts.obligationsPage');
  const me = useMe();
  const [status, setStatus] = useState<'' | ObligationStatus>('open');
  const [dueBefore, setDueBefore] = useState('');
  const [q, setQ] = useState('');
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (dueBefore) params.set('due_before', dueBefore);
  const key = useMemo(() => ['obligations', status, dueBefore] as const, [status, dueBefore]);
  const list = useQuery({ queryKey: key, queryFn: () => api.get<ObligationDTO[]>(`/obligations${params.size ? `?${params}` : ''}`), placeholderData: keepPreviousData });
  const dq = useDeferredValue(q);
  const rows = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    return (list.data ?? []).filter((o) => !needle || `${o.contractTitle} ${o.party} ${o.description} ${o.category}`.toLowerCase().includes(needle));
  }, [list.data, dq]);
  const canEdit = !!me.data && me.data.role !== 'viewer';

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader breadcrumb={[{ label: t('contracts'), href: '/contracts' }, { label: t('title') }]} title={t('title')} subtitle={t('subtitle')} />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('search')} className="pl-8" aria-label={t('search')} />
          </div>
          <Select value={status} onChange={(e) => setStatus(e.target.value as ObligationStatus | '')} className="w-full sm:w-36" aria-label={t('status')}>
            <option value="">{t('allStatuses')}</option>
            {OBLIGATION_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
          </Select>
          <label className="flex w-full items-center gap-2 text-ui text-fg-muted sm:w-auto">
            <span className="whitespace-nowrap">{t('dueBefore')}</span>
            <Input type="date" value={dueBefore} onChange={(e) => setDueBefore(e.target.value)} className="min-w-0 flex-1 sm:w-40 sm:flex-none" aria-label={t('dueBefore')} />
          </label>
        </div>
        {list.isLoading ? <SkeletonRows rows={6} />
          : list.isError ? <ErrorState description={t('loadError')} onRetry={() => void list.refetch()} />
            : !rows.length ? (
              <EmptyState icon={<CalendarClock />} title={t('emptyTitle')} description={t('emptyDescription')} />
            ) : <ObligationsTable rows={rows} showContract canEdit={canEdit} queryKey={key} onCite={(c, all) => setCite({ citation: c, all })} />}
      </div>
      {cite && <SourceOverlay cite={cite} onClose={() => setCite(null)} />}
    </div>
  );
}
