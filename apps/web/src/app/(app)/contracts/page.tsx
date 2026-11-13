'use client';
import { useDeferredValue, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { BookOpenCheck, CalendarClock, FileSignature, LayoutDashboard, Plus, Search } from 'lucide-react';
import { CONTRACT_STATUSES, type ContractStatus } from '@edura/shared';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@/i18n/format';
import {
  ActionBar, Button, EmptyState, ErrorState, Input, PageHeader, Select, SkeletonRows, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { contractsQuery } from '@/lib/route-queries';
import { usePrefetchRoute } from '@/lib/prefetch';
import { useMe } from '@/lib/hooks';
import { LabelCounts, RiskBadge, StatusBadge } from '@/components/contracts/shared';
import { StarterPackAction } from '@/components/activation/StarterPacks'; // Phase 13 — A1
const UploadContractDialog = dynamic(() => import('@/components/contracts/UploadContractDialog').then((m) => m.UploadContractDialog));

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
  const { intent } = usePrefetchRoute();
  const list = useQuery({
    ...contractsQuery(),
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'reviewing' || c.status === 'intake' && c.pendingCount > 0) ? 5000 : false),
  });

  const dq = useDeferredValue(q);
  const rows = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    return (list.data ?? []).filter((c) => (!status || c.status === status)
      && (!needle || `${c.title} ${c.counterparty} ${c.contractType} ${c.playbookName ?? ''}`.toLowerCase().includes(needle)));
  }, [list.data, dq, status]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={tr('contracts.title')}
        subtitle={tr('contracts.subtitle')}
        actions={canCreate ? <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('contracts.upload')}</Button> : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <ActionBar
          className="mb-4"
          leading={list.isLoading || (list.data?.length ?? 0) > 0 ? (
            <>
              <div className="relative w-56 sm:w-72">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('contracts.searchPlaceholder')} className="pl-8" aria-label={tr('contracts.searchLabel')} />
              </div>
              <Select value={status} onChange={(e) => setStatus(e.target.value as ContractStatus | '')} className="hidden w-40 sm:block" aria-label={tr('contracts.filterStatus')}>
                <option value="">{tr('contracts.allStatuses')}</option>
                {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{tr(`contracts.shared.status.${s}`)}</option>)}
              </Select>
            </>
          ) : undefined}
          actions={[
            { id: 'portfolio', label: tr('contracts.portfolio'), icon: <LayoutDashboard className="h-4 w-4" />, href: '/contracts/portfolio', variant: 'ghost' },
            { id: 'obligations', label: tr('contracts.obligations'), icon: <CalendarClock className="h-4 w-4" />, href: '/contracts/obligations', variant: 'ghost' },
            { id: 'playbooks', label: tr('contracts.playbooks'), icon: <BookOpenCheck className="h-4 w-4" />, href: '/contracts/playbooks', variant: 'ghost', hidden: !me.data || me.data.role === 'guest', priority: 1 },
          ]}
        />

        {list.isLoading ? (
          <TableContainer><SkeletonRows rows={6} header rowClassName="h-14" /></TableContainer>
        ) : list.isError ? (
          <ErrorState description={tr('contracts.loadError')} onRetry={() => void list.refetch()} />
        ) : !list.data?.length ? (
          <EmptyState
            icon={<FileSignature />}
            title={tr('contracts.noContracts')}
            description={tr('contracts.noContractsDescription')}
            action={canCreate ? <StarterPackAction area="contracts"><Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tr('contracts.upload')}</Button></StarterPackAction> : undefined}
          />
        ) : (
          <TableContainer>
            <Table className="min-w-[860px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[34%]">{tr('contracts.colContract')}</TableHead>
                  <TableHead>{tr('contracts.colCounterparty')}</TableHead>
                  <TableHead>{tr('contracts.colStatus')}</TableHead>
                  <TableHead>{tr('contracts.colRisk')}</TableHead>
                  <TableHead>{tr('contracts.colFindings')}</TableHead>
                  <TableHead>{tr('contracts.colPlaybook')}</TableHead>
                  <TableHead numeric>{tr('contracts.colUpdated')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow
                    key={c.id}
                    interactive
                    tabIndex={0}
                    onClick={() => router.push(`/contracts/${c.id}`)}
                    onKeyDown={(e) => { if (e.key === 'Enter') router.push(`/contracts/${c.id}`); }}
                    {...intent(`/contracts/${c.id}`)}
                    className="focus-visible:bg-surface-raised focus-visible:outline-none"
                  >
                    <TableCell className="max-w-[360px] py-2.5">
                      <div className="truncate font-medium text-fg" title={c.title}>{c.title}</div>
                      <div className="truncate text-xs text-fg-subtle [font-variant-numeric:normal]" title={c.fileName}>{c.contractType || tr('contracts.contractFallback')} · v{c.versionNumber} · {c.fileName}</div>
                    </TableCell>
                    <TableCell truncate title={c.counterparty || undefined} className="max-w-[200px] text-fg-muted">{c.counterparty || '—'}</TableCell>
                    <TableCell className="whitespace-nowrap"><StatusBadge status={c.status} /></TableCell>
                    <TableCell className="whitespace-nowrap">{c.riskLevel ? <RiskBadge risk={c.riskLevel} /> : <span className="text-fg-subtle">—</span>}</TableCell>
                    <TableCell><LabelCounts counts={c.labelCounts} pending={c.pendingCount} /></TableCell>
                    <TableCell truncate title={c.playbookName ?? undefined} className="max-w-[200px] text-fg-muted">{c.playbookName ?? '—'}</TableCell>
                    <TableCell numeric className="whitespace-nowrap text-xs text-fg-muted">{when(c.updatedAt, locale)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!rows.length && <EmptyState compact icon={<Search />} title={tr('contracts.noMatches')} />}
          </TableContainer>
        )}
      </div>
      {open && <UploadContractDialog open={open} onOpenChange={setOpen} />}
    </div>
  );
}
