'use client';
import { useTranslations } from 'next-intl';
import { PrefetchLink as Link } from '@/components/common/PrefetchLink';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { IntakeMemberDTO, IntakeRequestStatus, IntakeRequestSummaryDTO } from '@edura/shared';
import { Inbox } from 'lucide-react';
import {
  Badge, Card, EmptyState, Select, SkeletonRows, StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { OPEN_STATUS_OPTIONS, PRIORITY_TONE, STATUS_TONE, fmtDateTime, slaLabel } from './format';
import { NeededBy } from './IntakeP13'; // Phase 13 — L1

export function QueueList({
  rows, loading, canManage, members, empty,
}: {
  rows: IntakeRequestSummaryDTO[] | undefined;
  loading: boolean;
  canManage: boolean;
  members: IntakeMemberDTO[];
  empty: { title: string; description: string };
}) {
  const t = useTranslations('intake.queue');
  const ti = useTranslations('intake');
  if (loading && !rows) {
    return <TableContainer aria-busy="true" aria-label={t('loading')}><SkeletonRows rows={5} header rowClassName="h-[57px]" /></TableContainer>;
  }
  if (!rows?.length) return <EmptyState icon={<Inbox />} title={empty.title} description={empty.description} />;
  return (
    <>
      <TableContainer className="hidden md:block">
        <Table>
          <caption className="sr-only">{t('intakeRequests')}</caption>
          <TableHeader>
            <TableRow>
              <TableHead>{t('colReference')}</TableHead>
              <TableHead>{t('colRequest')}</TableHead>
              <TableHead>{t('colRequester')}</TableHead>
              <TableHead>{t('colPriority')}</TableHead>
              <TableHead>{t('colStatus')}</TableHead>
              <TableHead>{t('colAssignee')}</TableHead>
              <TableHead numeric>{t('colUpdated')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap font-mono text-xs text-fg-subtle">
                  <Link href={`/intake/${r.id}`} className="rounded underline-offset-2 hover:underline">{r.reference}</Link>
                </TableCell>
                <TableCell className="max-w-[320px]">
                  <Link href={`/intake/${r.id}`} className="block truncate font-medium hover:underline" title={r.title}>{r.title}</Link>
                  <div className="truncate text-xs text-fg-subtle">{r.typeName ?? t('noTypeYet')}{r.channel === 'portal' ? t('portalSuffix') : ''}</div>
                </TableCell>
                <TableCell truncate title={r.requesterName} className="max-w-[180px] text-fg-muted">{r.requesterName}</TableCell>
                <TableCell>
                  <PriorityCell r={r} />
                </TableCell>
                <TableCell>
                  {canManage && r.status !== 'resolved' ? (
                    <QuickStatus row={r} />
                  ) : (
                    <StatusDot tone={STATUS_TONE[r.status]} label={ti('status.' + r.status)} className="text-xs" />
                  )}
                </TableCell>
                <TableCell>
                  {canManage ? <QuickAssign row={r} members={members} /> : <span className="text-fg-muted">{r.assigneeName ?? t('unassigned')}</span>}
                </TableCell>
                <TableCell numeric className="whitespace-nowrap text-xs text-fg-subtle">{fmtDateTime(r.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <ul className="space-y-2 md:hidden" aria-label={t('intakeRequests')}>
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/intake/${r.id}`} className="block">
              <Card interactive className="p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-mono text-2xs text-fg-subtle">{r.reference}</div>
                    <div className="truncate font-medium">{r.title}</div>
                    <div className="truncate text-xs text-fg-muted">{r.typeName ?? t('noTypeYet')} · {r.requesterName}</div>
                  </div>
                  <StatusDot tone={STATUS_TONE[r.status]} label={ti('status.' + r.status)} className="shrink-0 text-xs" />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                  <PriorityBadge r={r} />
                  {slaLabel(r.slaDueAt, r.slaBreached) && <span className={cn(r.slaBreached && 'text-negative')}>{slaLabel(r.slaDueAt, r.slaBreached)}</span>}
                  <NeededBy neededBy={r.neededBy} conflict={r.neededByConflict} />
                  <span>{r.assigneeName ?? t('unassigned')}</span>
                </div>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function PriorityBadge({ r }: { r: IntakeRequestSummaryDTO }) {
  const ti = useTranslations('intake');
  return <Badge variant="dot" tone={PRIORITY_TONE[r.priority]}>{ti('priority.' + r.priority)}</Badge>;
}

function PriorityCell({ r }: { r: IntakeRequestSummaryDTO }) {
  const sla = slaLabel(r.slaDueAt, r.slaBreached);
  return (
    <div className="flex flex-col items-start">
      <PriorityBadge r={r} />
      {sla && <span className={cn('pl-3 text-2xs', r.slaBreached ? 'text-negative' : 'text-fg-subtle')}>{sla}</span>}
      <NeededBy neededBy={r.neededBy} conflict={r.neededByConflict} className="pl-3 text-2xs text-fg-subtle" />
    </div>
  );
}

function useUpdate(id: string) {
  const t = useTranslations('intake.queue');
  const qc = useQueryClient();
  // Optimistic: the row shows the change at once; the snapshot is restored if the API refuses it.
  return async (body: Record<string, unknown>, done: string, local?: Partial<IntakeRequestSummaryDTO>) => {
    const key = ['intake', 'requests'];
    await qc.cancelQueries({ queryKey: key });
    const prev = qc.getQueriesData<IntakeRequestSummaryDTO[]>({ queryKey: key });
    if (local) qc.setQueriesData<IntakeRequestSummaryDTO[]>({ queryKey: key }, (rows) => rows?.map((r) => (r.id === id ? { ...r, ...local } : r)));
    try {
      await api.patch(`/intake/requests/${id}`, body);
      toast.success(done);
    } catch (e) {
      prev.forEach(([k, d]) => qc.setQueryData(k, d));
      toast.error(e instanceof ApiError ? e.message : t('updateFailed'));
    } finally {
      await qc.invalidateQueries({ queryKey: ['intake'] });
    }
  };
}

function QuickAssign({ row, members }: { row: IntakeRequestSummaryDTO; members: IntakeMemberDTO[] }) {
  const t = useTranslations('intake.queue');
  const update = useUpdate(row.id);
  return (
    <Select
      aria-label={t('assigneeFor', { ref: row.reference })}
      className="h-7 w-40 border-transparent bg-transparent text-xs hover:border-border"
      value={row.assigneeId ?? ''}
      onChange={(e) => void update({ assigneeId: e.target.value || null }, t('assigneeUpdated'), { assigneeId: e.target.value || null, assigneeName: members.find((m) => m.id === e.target.value)?.name ?? null })}
    >
      <option value="">{t('unassigned')}</option>
      {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </Select>
  );
}

function QuickStatus({ row }: { row: IntakeRequestSummaryDTO }) {
  const t = useTranslations('intake.queue');
  const ti = useTranslations('intake');
  const update = useUpdate(row.id);
  const options = OPEN_STATUS_OPTIONS.includes(row.status) ? OPEN_STATUS_OPTIONS : [...OPEN_STATUS_OPTIONS, row.status as IntakeRequestStatus];
  return (
    <Select
      aria-label={t('statusFor', { ref: row.reference })}
      className="h-7 w-44 border-transparent bg-transparent text-xs hover:border-border"
      value={row.status}
      onChange={(e) => void update({ status: e.target.value }, t('statusUpdated'), { status: e.target.value as IntakeRequestStatus })}
    >
      {options.map((s) => <option key={s} value={s}>{ti('status.' + s)}</option>)}
    </Select>
  );
}
