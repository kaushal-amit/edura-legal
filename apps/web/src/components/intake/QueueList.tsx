'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { IntakeMemberDTO, IntakeRequestStatus, IntakeRequestSummaryDTO } from '@edura/shared';
import { Badge, EmptyState, Select, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { OPEN_STATUS_OPTIONS, PRIORITY_TONE, STATUS_TONE, fmtDateTime, slaLabel } from './format';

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
    return (
      <div className="space-y-2" aria-busy="true" aria-label={t('loading')}>
        {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
      </div>
    );
  }
  if (!rows?.length) return <EmptyState title={empty.title} description={empty.description} />;
  return (
    <>
      <div className="hidden overflow-hidden rounded-lg border border-border bg-surface md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{t('intakeRequests')}</caption>
          <thead className="border-b border-border bg-surface-2 text-xs text-fg-muted">
            <tr>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colReference')}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colRequest')}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colRequester')}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colPriority')}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colStatus')}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colAssignee')}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{t('colUpdated')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-border last:border-0 hover:bg-surface-2/60">
                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-fg-muted">
                  <Link href={`/intake/${r.id}`} className="rounded underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">{r.reference}</Link>
                </td>
                <td className="max-w-[320px] px-3 py-2.5">
                  <Link href={`/intake/${r.id}`} className="block truncate font-medium hover:underline">{r.title}</Link>
                  <div className="truncate text-xs text-fg-subtle">{r.typeName ?? t('noTypeYet')}{r.channel === 'portal' ? t('portalSuffix') : ''}</div>
                </td>
                <td className="max-w-[180px] truncate px-3 py-2.5 text-fg-muted">{r.requesterName}</td>
                <td className="px-3 py-2.5">
                  <PriorityCell r={r} />
                </td>
                <td className="px-3 py-2.5">
                  {canManage && r.status !== 'resolved' ? (
                    <QuickStatus row={r} />
                  ) : (
                    <Badge tone={STATUS_TONE[r.status]}>{ti('status.' + r.status)}</Badge>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  {canManage ? <QuickAssign row={r} members={members} /> : <span className="text-fg-muted">{r.assigneeName ?? t('unassigned')}</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-xs text-fg-muted">{fmtDateTime(r.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-2 md:hidden" aria-label="Intake requests">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/intake/${r.id}`} className="block rounded-lg border border-border bg-surface p-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] text-fg-subtle">{r.reference}</div>
                  <div className="truncate font-medium">{r.title}</div>
                  <div className="truncate text-xs text-fg-muted">{r.typeName ?? t('noTypeYet')} · {r.requesterName}</div>
                </div>
                <Badge tone={STATUS_TONE[r.status]} className="shrink-0">{ti('status.' + r.status)}</Badge>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                <PriorityBadge r={r} />
                {slaLabel(r.slaDueAt, r.slaBreached) && <span className={cn(r.slaBreached && 'text-negative')}>{slaLabel(r.slaDueAt, r.slaBreached)}</span>}
                <span>· {r.assigneeName ?? t('unassigned')}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function PriorityBadge({ r }: { r: IntakeRequestSummaryDTO }) {
  const ti = useTranslations('intake');
  return <Badge tone={PRIORITY_TONE[r.priority]}>{ti('priority.' + r.priority)}</Badge>;
}

function PriorityCell({ r }: { r: IntakeRequestSummaryDTO }) {
  const sla = slaLabel(r.slaDueAt, r.slaBreached);
  return (
    <div className="flex flex-col items-start gap-1">
      <PriorityBadge r={r} />
      {sla && <span className={cn('text-[11px]', r.slaBreached ? 'text-negative' : 'text-fg-subtle')}>{sla}</span>}
    </div>
  );
}

function useUpdate(id: string) {
  const t = useTranslations('intake.queue');
  const qc = useQueryClient();
  return async (body: Record<string, unknown>, done: string) => {
    try {
      await api.patch(`/intake/requests/${id}`, body);
      toast.success(done);
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('updateFailed'));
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
      className="h-8 w-40 text-xs"
      value={row.assigneeId ?? ''}
      onChange={(e) => void update({ assigneeId: e.target.value || null }, t('assigneeUpdated'))}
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
      className="h-8 w-44 text-xs"
      value={row.status}
      onChange={(e) => void update({ status: e.target.value }, t('statusUpdated'))}
    >
      {options.map((s) => <option key={s} value={s}>{ti('status.' + s)}</option>)}
    </Select>
  );
}
