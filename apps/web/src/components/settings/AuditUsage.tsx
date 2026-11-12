'use client';
import { Fragment, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronRight, ScrollText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { AUDIT_ACTIONS, type AuditEventDTO, type Paginated, type UsageReportDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Button, Card, EmptyState, ErrorState, Select, Skeleton, SkeletonRows } from '@/components/ui';
import { useMembers } from './AdminSections';
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { SettingsSection } from '@/components/ui';

const fmtTime = (iso: string) => new Date(iso).toLocaleString(appLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
    placeholderData: keepPreviousData,
  });
  const events = log.data?.pages.flatMap((p) => p.items) ?? [];
  const groups = Array.from(new Set(AUDIT_ACTIONS.map((a) => a.split('.')[0]!)));

  return (
    <SettingsSection title={tu('title')} description={tu('description')}>
      <div className="flex flex-wrap items-center gap-2">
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

      {log.isLoading && <SkeletonRows rows={8} />}
      {log.isError && <ErrorState title={tu('loadError')} description={errorMessage(log.error)} onRetry={() => log.refetch()} />}
      {log.data && events.length === 0 && (
        <Card><EmptyState compact icon={<ScrollText className="h-7 w-7" />} title={tu('noEvents')} description={action || userId ? tu('noMatch') : tu('noActivityYet')} /></Card>
      )}
      {events.length > 0 && (
        <TableContainer className={cn('transition-opacity', log.isPlaceholderData && 'opacity-60')}>
          <Table className="min-w-[720px]">
            <TableHeader>
              <TableRow><TableHead className="w-8" /><TableHead>{tu('colTime')}</TableHead><TableHead>{tu('colMember')}</TableHead><TableHead>{tu('colAction')}</TableHead><TableHead>{tu('colResource')}</TableHead><TableHead>{tu('colIp')}</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => {
                const hasMeta = Object.keys(e.metadata ?? {}).length > 0;
                const expanded = open === e.id;
                return (
                  <Fragment key={e.id}>
                    <TableRow interactive={hasMeta} onClick={() => hasMeta && setOpen(expanded ? null : e.id)}>
                      <TableCell className="w-8 pr-0">
                        {hasMeta && (
                          <button type="button" aria-label={expanded ? tu('hideDetails') : tu('showDetails')} aria-expanded={expanded} className="rounded p-0.5 text-fg-subtle hover:text-fg" onClick={(ev) => { ev.stopPropagation(); setOpen(expanded ? null : e.id); }}>
                            <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-90')} />
                          </button>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums text-fg-muted">{fmtTime(e.createdAt)}</TableCell>
                      <TableCell>{e.userEmail ?? <span className="text-fg-subtle">{tu('system')}</span>}</TableCell>
                      <TableCell><code className="rounded bg-surface-sunken px-1.5 py-0.5 text-xs">{e.action}</code></TableCell>
                      <TableCell className="text-fg-muted">
                        {e.resourceType ? <>{e.resourceType}{e.resourceId && <span className="ml-1 font-mono text-2xs text-fg-subtle" title={e.resourceId}>{e.resourceId.slice(0, 8)}</span>}</> : '—'}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-fg-muted">{e.ip ?? '—'}</TableCell>
                    </TableRow>
                    {expanded && (
                      <TableRow className="bg-surface-raised">
                        <TableCell />
                        <TableCell colSpan={5}>
                          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-border bg-surface p-3 text-xs leading-relaxed">{JSON.stringify(e.metadata, null, 2)}</pre>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {log.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="secondary" loading={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>{tu('loadMore')}</Button>
        </div>
      )}
    </SettingsSection>
  );
}

// ── Usage ───────────────────────────────────────────────
import { appLocale, compact } from '@/lib/utils';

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
        {active ? <><span className="font-medium text-fg">{active.count.toLocaleString(appLocale())}</span> {tu('queriesOn', { count: active.count, day: fmtDay(active.day) })}</> : tu('hoverHint')}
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
  if (rows.length === 0) return <p className="py-6 text-center text-ui text-fg-subtle">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-ui">
          <span className="truncate" title={r.label}>{r.label}</span>
          <span className="tabular-nums text-fg-muted">{r.count.toLocaleString(appLocale())}</span>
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
  const usage = useQuery({ queryKey: ['admin', 'usage', days], queryFn: () => api.get<UsageReportDTO>(`/admin/usage?days=${days}`), placeholderData: keepPreviousData });
  const u = usage.data;

  return (
    <SettingsSection
        title={tu('usageTitle')}
        description={tu('usageDescription')}
        actions={
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label={tu('period')} className="w-36">
            <option value="7">{tu('last7')}</option>
            <option value="30">{tu('last30')}</option>
            <option value="90">{tu('last90')}</option>
          </Select>
        }>
      {usage.isLoading && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[76px] rounded-lg" />)}</div>
          <Skeleton className="h-64 rounded-lg" />
        </div>
      )}
      {usage.isError && <ErrorState title={tu('usageLoadError')} description={errorMessage(usage.error)} onRetry={() => usage.refetch()} />}
      {u && (
        <div className={cn('flex flex-col gap-3', usage.isFetching && 'opacity-70')}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={tu('statQueries')} value={compact.format(u.totals.queries)} exact={u.totals.queries.toLocaleString(appLocale())} />
            <Stat label={tu('statActive')} value={u.totals.activeUsers.toLocaleString(appLocale())} />
            <Stat label={tu('statInput')} value={compact.format(u.totals.inputTokens)} exact={u.totals.inputTokens.toLocaleString(appLocale())} />
            <Stat label={tu('statOutput')} value={compact.format(u.totals.outputTokens)} exact={u.totals.outputTokens.toLocaleString(appLocale())} />
          </div>
          <Card className="p-4">
            <h3 className="mb-2 text-sm font-semibold">{tu('queriesPerDay')}</h3>
            {u.byDay.length === 0 || u.byDay.every((d) => d.count === 0)
              ? <p className="py-10 text-center text-ui text-fg-subtle">{tu('noActivityPeriod')}</p>
              : <DailyChart data={u.byDay} />}
          </Card>
          <div className="grid gap-3 lg:grid-cols-2">
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">{tu('byFeature')}</h3>
              <BarList rows={[...u.byFeature].sort((a, b) => b.count - a.count).map((f) => ({ key: f.feature, label: actionLabel(f.feature), count: f.count }))} empty={tu('noActivityPeriod')} />
            </Card>
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">{tu('byMember')}</h3>
              <BarList rows={[...u.byUser].sort((a, b) => b.count - a.count).slice(0, 12).map((m) => ({ key: m.userId, label: m.email, count: m.count }))} empty={tu('noActivityPeriod')} />
            </Card>
          </div>
          <MatterCostPanel days={days} />{/* Phase 8 — M */}
        </div>
      )}
    </SettingsSection>
  );
}
