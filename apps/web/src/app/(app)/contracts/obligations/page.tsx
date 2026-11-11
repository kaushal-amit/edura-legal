'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, ChevronLeft } from 'lucide-react';
import { OBLIGATION_STATUSES, type Citation, type ObligationDTO, type ObligationStatus } from '@edura/shared';
import { EmptyState, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { ObligationsTable } from '@/components/contracts/ObligationsTable';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function ObligationsRegisterPage() {
  const me = useMe();
  const [status, setStatus] = useState<'' | ObligationStatus>('open');
  const [dueBefore, setDueBefore] = useState('');
  const [q, setQ] = useState('');
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (dueBefore) params.set('due_before', dueBefore);
  const key = useMemo(() => ['obligations', status, dueBefore] as const, [status, dueBefore]);
  const list = useQuery({ queryKey: key, queryFn: () => api.get<ObligationDTO[]>(`/obligations${params.size ? `?${params}` : ''}`) });
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list.data ?? []).filter((o) => !needle || `${o.contractTitle} ${o.party} ${o.description} ${o.category}`.toLowerCase().includes(needle));
  }, [list.data, q]);
  const canEdit = !!me.data && me.data.role !== 'viewer';

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title="Obligations" subtitle="Every party's obligations across your contracts, with due dates and the clause they come from." />
      <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
        <Link href="/contracts" className="mb-4 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />Contracts</Link>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search obligations" className="w-64" aria-label="Search obligations" />
          <Select value={status} onChange={(e) => setStatus(e.target.value as ObligationStatus | '')} className="w-36" aria-label="Status">
            <option value="">All statuses</option>
            {OBLIGATION_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            Due before
            <Input type="date" value={dueBefore} onChange={(e) => setDueBefore(e.target.value)} className="w-40" aria-label="Due before" />
          </label>
        </div>
        {list.isLoading ? <Skeleton className="h-60 w-full" />
          : list.isError ? <p role="alert" className="text-sm text-negative">Could not load obligations.</p>
            : !rows.length ? (
              <EmptyState icon={<CalendarClock className="h-8 w-8" />} title="No obligations" description="Open a contract and use Extract obligations on its Obligations tab to populate the register." />
            ) : <ObligationsTable rows={rows} showContract canEdit={canEdit} queryKey={key} onCite={(c, all) => setCite({ citation: c, all })} />}
      </div>
      <SourceOverlay cite={cite} onClose={() => setCite(null)} />
    </div>
  );
}
