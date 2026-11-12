'use client';
import { Fragment, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronRight, ScrollText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AUDIT_ACTIONS, type AuditEventDTO, type Paginated, type UsageReportDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Button, Card, EmptyState, Select, Skeleton } from '@/components/ui';
import { SectionHeading } from './ProfileMemory';
import { useMembers } from './AdminSections';

const th = 'px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-4 py-2 align-top text-[13px]';
const fmtTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const actionLabel = (a: string) => a.replace(/[._]/g, ' ');

// ── Audit log ───────────────────────────────────────────
export function AuditSection() {
  const tu = useTranslations('settingsL.audit');
  const [action, setAction] = useState('');
  const [userId, setUserId] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const members = useMembers();

  const log = useInfiniteQuery({
    queryKey: ['admin', 'audit', { action, userId }],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (action) p.set('action', action);
      if (userId) p.set('userId', userId);
      if (pageParam) p.set('cursor', pageParam);
      return api.get<Paginated<AuditEventDTO>>(`/admin/audit?${p.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const events = log.data?.pages.flatMap((p) => p.items) ?? [];
  const groups = Array.from(new Set(AUDIT_ACTIONS.map((a) => a.split('.')[0]!)));

  return (
    <section>
      <SectionHeading title={tu('title')} description={tu('description')} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select value={action} onChange={(e) => setAction(e.target.value)} aria-label={tu('filterAction')} className="w-56">
          <option value="">{tu('allActions')}</option>
          {groups.map((g) => (
            <optgroup key={g} label={g[0]!.toUpperCase() + g.slice(1)}>
              {AUDIT_ACTIONS.filter((a) => a.startsWith(g + '.')).map((a) => <option key={a} value={a}>{a}</option>)}
            </optgroup>
          ))}
        </Select>
        <Select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label={tu('filterMember')} className="w-56">
          <option value="">{tu('allMembers')}</option>
          {members.data?.members.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
        </Select>
        {(action || userId) && <Button variant="ghost" size="sm" onClick={() => { setAction(''); setUserId(''); }}>{tu('clearFilters')}</Button>}
        {events.length > 0 && <span className="ml-auto text-xs text-fg-subtle">{tu('eventsCount', { count: `${events.length}${log.hasNextPage ? '+' : ''}` })}</span>}
      </div>

      {log.isLoading && <Skeleton className="h-72 rounded-lg" />}
      {log.isError && <EmptyState title={tu('loadError')} description={errorMessage(log.error)} action={<Button variant="outline" onClick={() => log.refetch()}>{tu('retry')}</Button>} />}
      {log.data && events.length === 0 && (
        <Card><EmptyState icon={<ScrollText className="h-7 w-7" />} title={tu('noEvents')} description={action || userId ? tu('noMatch') : tu('noActivityYet')} /></Card>
      )}
      {events.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[720px]">
            <thead className="border-b border-border bg-surface-2/60">
              <tr><th className={cn(th, 'w-8 px-2')} /><th className={th}>{tu('colTime')}</th><th className={th}>{tu('colMember')}</th><th className={th}>{tu('colAction')}</th><th className={th}>{tu('colResource')}</th><th className={th}>{tu('colIp')}</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.map((e) => {
                const hasMeta = Object.keys(e.metadata ?? {}).length > 0;
                const expanded = open === e.id;
                return (
                  <Fragment key={e.id}>
                    <tr className={cn(hasMeta && 'cursor-pointer hover:bg-surface-2/60')} onClick={() => hasMeta && setOpen(expanded ? null : e.id)}>
                      <td className={cn(td, 'px-2')}>
                        {hasMeta && (
                          <button type="button" aria-label={expanded ? tu('hideDetails') : tu('showDetails')} aria-expanded={expanded} className="rounded p-0.5 text-fg-subtle hover:text-fg" onClick={(ev) => { ev.stopPropagation(); setOpen(expanded ? null : e.id); }}>
                            <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-90')} />
                          </button>
                        )}
                      </td>
                      <td className={cn(td, 'whitespace-nowrap tabular-nums text-fg-muted')}>{fmtTime(e.createdAt)}</td>
                      <td className={td}>{e.userEmail ?? <span className="text-fg-subtle">{tu('system')}</span>}</td>
                      <td className={td}><code className="rounded bg-surface-2 px-1.5 py-0.5 text-xs">{e.action}</code></td>
                      <td className={cn(td, 'text-fg-muted')}>
                        {e.resourceType ? <>{e.resourceType}{e.resourceId && <span className="ml-1 font-mono text-[11px] text-fg-subtle" title={e.resourceId}>{e.resourceId.slice(0, 8)}</span>}</> : '—'}
                      </td>
                      <td className={cn(td, 'font-mono text-xs text-fg-muted')}>{e.ip ?? '—'}</td>
                    </tr>
                    {expanded && (
                      <tr className="bg-surface-2/40">
                        <td />
                        <td colSpan={5} className="px-4 pb-3 pt-1">
                          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-border bg-surface p-3 text-xs leading-relaxed">{JSON.stringify(e.metadata, null, 2)}</pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {log.hasNextPage && (
        <div className="mt-3 flex justify-center">
          <Button variant="outline" loading={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>{tu('loadMore')}</Button>
        </div>
      )}
    </section>
  );
}

// ── Usage ───────────────────────────────────────────────
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

function Stat({ label, value, exact }: { label: string; value: string; exact?: string }) {
  return (
    <Card className="px-4 py-3.5">
      <div className="text-xs text-fg-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight" title={exact}>{value}</div>
    </Card>
  );
}

/** Daily activity as plain SVG columns with a labelled value axis. */
function DailyChart({ data }: { data: UsageReportDTO['byDay'] }) {
  const tu = useTranslations('settingsL.audit');
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.count));
  const top = max <= 4 ? max : Math.ceil(max / 4) * 4;
  const W = 720, H = 200, padL = 36, padB = 22, padT = 8;
  const innerW = W - padL - 4, innerH = H - padB - padT;
  const slot = innerW / Math.max(1, data.length);
  const barW = Math.max(2, Math.min(28, slot - 2));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(top * f)).filter((v, i, a) => a.indexOf(v) === i);
  const fmtDay = (d: string) => new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const labelEvery = Math.max(1, Math.ceil(data.length / 8));
  const active = hover !== null ? data[hover] : null;

  return (
    <div>
      <div className="mb-1 h-5 text-xs text-fg-muted" aria-live="polite">
        {active ? <><span className="font-medium text-fg">{active.count.toLocaleString()}</span> {tu('queriesOn', { count: active.count, day: fmtDay(active.day) })}</> : tu('hoverHint')}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={tu('queriesPerDay')}>
        {ticks.map((t) => {
          const y = padT + innerH - (t / top) * innerH;
          return (
            <g key={t}>
              <line x1={padL} x2={W - 4} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize={10} fill="var(--fg-subtle)">{compact.format(t)}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const h = (d.count / top) * innerH;
          const x = padL + i * slot + (slot - barW) / 2;
          return (
            <g key={d.day}>
              <rect
                x={padL + i * slot} y={padT} width={slot} height={innerH} fill="transparent" tabIndex={0}
                aria-label={`${fmtDay(d.day)}: ${d.count}`}
                onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              />
              <rect x={x} y={padT + innerH - h} width={barW} height={Math.max(h, d.count > 0 ? 1.5 : 0)} rx={2} fill="var(--accent)" opacity={hover === null || hover === i ? 1 : 0.45} pointerEvents="none" />
              {i % labelEvery === 0 && <text x={padL + i * slot + slot / 2} y={H - 6} textAnchor="middle" fontSize={10} fill="var(--fg-subtle)">{fmtDay(d.day)}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function BarList({ rows, empty }: { rows: { key: string; label: string; count: number }[]; empty: string }) {
  if (rows.length === 0) return <p className="py-6 text-center text-[13px] text-fg-subtle">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-[13px]">
          <span className="truncate" title={r.label}>{r.label}</span>
          <span className="tabular-nums text-fg-muted">{r.count.toLocaleString()}</span>
          <span className="col-span-2 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(1, (r.count / max) * 100)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

import { MatterCostPanel } from '@/components/insights/CostPanels'; // Phase 8 — M

export function UsageSection() {
  const tu = useTranslations('settingsL.audit');
  const [days, setDays] = useState(30);
  const usage = useQuery({ queryKey: ['admin', 'usage', days], queryFn: () => api.get<UsageReportDTO>(`/admin/usage?days=${days}`) });
  const u = usage.data;

  return (
    <section>
      <SectionHeading
        title={tu('usageTitle')}
        description={tu('usageDescription')}
        actions={
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label={tu('period')} className="w-36">
            <option value="7">{tu('last7')}</option>
            <option value="30">{tu('last30')}</option>
            <option value="90">{tu('last90')}</option>
          </Select>
        }
      />
      {usage.isLoading && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[76px] rounded-lg" />)}</div>
          <Skeleton className="h-64 rounded-lg" />
        </div>
      )}
      {usage.isError && <EmptyState title={tu('usageLoadError')} description={errorMessage(usage.error)} action={<Button variant="outline" onClick={() => usage.refetch()}>{tu('retry')}</Button>} />}
      {u && (
        <div className={cn('flex flex-col gap-3', usage.isFetching && 'opacity-70')}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={tu('statQueries')} value={compact.format(u.totals.queries)} exact={u.totals.queries.toLocaleString()} />
            <Stat label={tu('statActive')} value={u.totals.activeUsers.toLocaleString()} />
            <Stat label={tu('statInput')} value={compact.format(u.totals.inputTokens)} exact={u.totals.inputTokens.toLocaleString()} />
            <Stat label={tu('statOutput')} value={compact.format(u.totals.outputTokens)} exact={u.totals.outputTokens.toLocaleString()} />
          </div>
          <Card className="p-4">
            <h3 className="mb-2 text-[13px] font-medium">{tu('queriesPerDay')}</h3>
            {u.byDay.length === 0 || u.byDay.every((d) => d.count === 0)
              ? <p className="py-10 text-center text-[13px] text-fg-subtle">{tu('noActivityPeriod')}</p>
              : <DailyChart data={u.byDay} />}
          </Card>
          <div className="grid gap-3 lg:grid-cols-2">
            <Card className="p-4">
              <h3 className="mb-3 text-[13px] font-medium">{tu('byFeature')}</h3>
              <BarList rows={[...u.byFeature].sort((a, b) => b.count - a.count).map((f) => ({ key: f.feature, label: actionLabel(f.feature), count: f.count }))} empty={tu('noActivityPeriod')} />
            </Card>
            <Card className="p-4">
              <h3 className="mb-3 text-[13px] font-medium">{tu('byMember')}</h3>
              <BarList rows={[...u.byUser].sort((a, b) => b.count - a.count).slice(0, 12).map((m) => ({ key: m.userId, label: m.email, count: m.count }))} empty={tu('noActivityPeriod')} />
            </Card>
          </div>
          <MatterCostPanel days={days} />{/* Phase 8 — M */}
        </div>
      )}
    </section>
  );
}
