'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { BookOpenCheck, CalendarClock, FileSignature, LayoutDashboard, Plus, Search } from 'lucide-react';
import { CONTRACT_STATUSES, type ContractStatus, type ContractSummaryDTO } from '@edura/shared';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@/i18n/format';
import { Button, EmptyState, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { LabelCounts, RiskBadge, StatusBadge } from '@/components/contracts/shared';
import { UploadContractDialog } from '@/components/contracts/UploadContractDialog';

function when(iso: string, locale: string): string {
  return formatDate(iso, locale);
}

export default function ContractsPage() {
  const tr = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const me = useMe();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | ContractStatus>('');
  const list = useQuery({
    queryKey: ['contracts'],
    queryFn: () => api.get<ContractSummaryDTO[]>('/contracts'),
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'reviewing' || c.status === 'intake' && c.pendingCount > 0) ? 5000 : false),
  });

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list.data ?? []).filter((c) => (!status || c.status === status)
      && (!needle || `${c.title} ${c.counterparty} ${c.contractType} ${c.playbookName ?? ''}`.toLowerCase().includes(needle)));
  }, [list.data, q, status]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={tr('contracts.title')}
        subtitle={tr('contracts.subtitle')}
        actions={(
          <>
            <Link href="/contracts/portfolio"><Button variant="secondary"><LayoutDashboard className="h-4 w-4" />{tr('contracts.portfolio')}</Button></Link>
            <Link href="/contracts/obligations"><Button variant="secondary"><CalendarClock className="h-4 w-4" />{tr('contracts.obligations')}</Button></Link>
            {me.data && me.data.role !== 'guest' && <Link href="/contracts/playbooks"><Button variant="secondary"><BookOpenCheck className="h-4 w-4" />{tr('contracts.playbooks')}</Button></Link>}
            {canCreate && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('contracts.upload')}</Button>}
          </>
        )}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
        {(list.data?.length ?? 0) > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="relative w-72">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('contracts.searchPlaceholder')} className="pl-8" aria-label={tr('contracts.searchLabel')} />
            </div>
            <Select value={status} onChange={(e) => setStatus(e.target.value as ContractStatus | '')} className="w-44" aria-label={tr('contracts.filterStatus')}>
              <option value="">{tr('contracts.allStatuses')}</option>
              {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{s[0]!.toUpperCase() + s.slice(1)}</option>)}
            </Select>
          </div>
        )}

        {list.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : list.isError ? (
          <p role="alert" className="text-sm text-negative">{tr('contracts.loadError')}</p>
        ) : !list.data?.length ? (
          <EmptyState
            icon={<FileSignature className="h-8 w-8" />}
            title={tr('contracts.noContracts')}
            description={tr('contracts.noContractsDescription')}
            action={canCreate ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('contracts.upload')}</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[880px] text-left text-[13px]">
              <thead className="bg-surface-2 text-xs text-fg-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{tr('contracts.colContract')}</th>
                  <th className="px-3 py-2 font-medium">{tr('contracts.colCounterparty')}</th>
                  <th className="px-3 py-2 font-medium">{tr('contracts.colPlaybook')}</th>
                  <th className="px-3 py-2 font-medium">{tr('contracts.colStatus')}</th>
                  <th className="px-3 py-2 font-medium">{tr('contracts.colFindings')}</th>
                  <th className="px-3 py-2 font-medium">{tr('contracts.colUpdated')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr
                    key={c.id}
                    tabIndex={0}
                    onClick={() => router.push(`/contracts/${c.id}`)}
                    onKeyDown={(e) => { if (e.key === 'Enter') router.push(`/contracts/${c.id}`); }}
                    className="cursor-pointer border-t border-border bg-surface hover:bg-surface-2 focus:bg-surface-2 focus:outline-none"
                  >
                    <td className="max-w-[320px] px-3 py-2.5">
                      <div className="truncate font-medium">{c.title}</div>
                      <div className="truncate text-xs text-fg-muted">{c.contractType || 'Contract'} · v{c.versionNumber} · {c.fileName}</div>
                    </td>
                    <td className="max-w-[200px] truncate px-3 py-2.5 text-fg-muted">{c.counterparty || '—'}</td>
                    <td className="max-w-[200px] truncate px-3 py-2.5 text-fg-muted">{c.playbookName ?? '—'}</td>
                    <td className="px-3 py-2.5"><div className="flex items-center gap-1.5"><StatusBadge status={c.status} /><RiskBadge risk={c.riskLevel} /></div></td>
                    <td className="px-3 py-2.5"><LabelCounts counts={c.labelCounts} pending={c.pendingCount} /></td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs text-fg-muted">{when(c.updatedAt, locale)}</td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-sm text-fg-muted">{tr('contracts.noMatches')}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <UploadContractDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
