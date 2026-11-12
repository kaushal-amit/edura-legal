'use client';
// Phase 8 — P: per-space analytics tab and SCIM guest groups (admins map a group to the space as guests).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { RefreshCw, Trash2, UsersRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { GroupDTO, SpaceAnalyticsDTO, SpaceDetailDTO, SpaceGuestGroupDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';

const fmtDate = (s: string) => new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function SpaceAnalyticsTab({ space }: { space: SpaceDetailDTO }) {
  const t = useTranslations('sharingP8.analytics');
  const tsp = useTranslations('spaces');
  const [days, setDays] = useState(30);
  const q = useQuery({
    queryKey: ['spaces', space.id, 'analytics', days],
    queryFn: () => api.get<SpaceAnalyticsDTO>(`/spaces/${space.id}/analytics?days=${days}`),
  });
  if (q.isLoading) return <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>;
  if (q.isError) return <EmptyState title={t('unavailable')} description={errorMessage(q.error)} />;
  const a = q.data!;
  const max = Math.max(1, ...a.activity.map((d) => d.events));
  const stat = (label: string, value: number) => (
    <Card className="flex flex-col gap-1 p-4"><span className="text-xs text-fg-muted">{label}</span><span className="font-display text-2xl tabular-nums">{value}</span></Card>
  );
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{t('heading')}</h2>
        <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label={t('period')} className="w-40">
          {[7, 30, 90].map((d) => <option key={d} value={d}>{t('lastDays', { days: d })}</option>)}
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {stat(t('events'), a.totals.events)}
        {stat(t('activeUsers'), a.totals.activeUsers)}
        {stat(t('activeGuests'), a.totals.guestsActive)}
        {stat(t('runs'), a.totals.runs)}
        {stat(t('resources'), a.totals.resources)}
      </div>
      <Card className="p-4">
        <h3 className="mb-3 text-xs font-medium text-fg-muted">{t('activity')}</h3>
        <div className="flex h-28 items-end gap-[2px]" role="img" aria-label={t('activityAria', { days: a.days, events: a.totals.events })}>
          {a.activity.map((d) => (
            <div key={d.date} className="flex-1 rounded-t bg-accent/70" style={{ height: `${Math.max(2, (d.events / max) * 100)}%` }}
              title={t('dayTip', { date: fmtDate(d.date), events: d.events, users: d.users })} />
          ))}
        </div>
        <div className="mt-1 flex justify-between text-2xs text-fg-subtle">
          <span>{a.activity[0] ? fmtDate(a.activity[0].date) : ''}</span>
          <span>{a.activity.length ? fmtDate(a.activity[a.activity.length - 1]!.date) : ''}</span>
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <h3 className="mb-2 text-xs font-medium text-fg-muted">{t('topUsers')}</h3>
          {a.activeUsers.length === 0 ? <p className="text-xs text-fg-subtle">{t('noActivity')}</p> : (
            <ul className="divide-y divide-border text-ui">
              {a.activeUsers.slice(0, 10).map((u) => (
                <li key={u.user.id} className="flex items-center gap-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate">{u.user.name}</span>
                  <Badge tone={u.role === 'guest' ? 'caution' : 'neutral'}>{tsp.has(`tabs.role.${u.role}`) ? tsp(`tabs.role.${u.role}`) : u.role}</Badge>
                  <span className="w-12 text-right tabular-nums text-fg-muted">{u.events}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-4">
          <h3 className="mb-2 text-xs font-medium text-fg-muted">{t('recentRuns')}</h3>
          {a.runs.recent.length === 0 ? <p className="text-xs text-fg-subtle">{t('noRuns')}</p> : (
            <ul className="divide-y divide-border text-ui">
              {a.runs.recent.map((r) => (
                <li key={r.id} className="flex items-center gap-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate" title={r.task}>{r.task}</span>
                  <Badge>{r.status}</Badge>
                  <span className="text-2xs text-fg-subtle">{fmtDate(r.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
          {a.topActions.length > 0 && (
            <>
              <h3 className="mb-2 mt-4 text-xs font-medium text-fg-muted">{t('topActions')}</h3>
              <ul className="flex flex-wrap gap-1.5">{a.topActions.map((x) => <li key={x.action}><Badge>{x.action} · {x.count}</Badge></li>)}</ul>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

/** Admins only: map a (SCIM) group to this space as guests from one external organisation. */
export function SpaceGuestGroupsCard({ space }: { space: SpaceDetailDTO }) {
  const t = useTranslations('sharingP8.guestGroups');
  const me = useMe();
  const qc = useQueryClient();
  const admin = me.data?.role === 'owner' || me.data?.role === 'admin';
  const key = ['spaces', space.id, 'guest-groups'];
  const links = useQuery({ queryKey: key, queryFn: () => api.get<SpaceGuestGroupDTO[]>(`/spaces/${space.id}/guest-groups`), enabled: space.canManage });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<GroupDTO[]>('/groups'), enabled: admin });
  const [groupId, setGroupId] = useState('');
  const [domain, setDomain] = useState('');
  const after = (data: SpaceGuestGroupDTO[], msg: string) => {
    qc.setQueryData(key, data);
    qc.invalidateQueries({ queryKey: ['space', space.id] });
    qc.invalidateQueries({ queryKey: ['spaces'] });
    toast.success(msg);
  };
  const link = useMutation({
    mutationFn: () => api.post<SpaceGuestGroupDTO[]>(`/spaces/${space.id}/guest-groups`, { groupId, externalDomain: domain.trim().toLowerCase() }),
    onSuccess: (d) => { after(d, t('linked')); setGroupId(''); setDomain(''); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sync = useMutation({
    mutationFn: (id: string) => api.post<SpaceGuestGroupDTO[]>(`/spaces/${space.id}/guest-groups/${id}/sync`),
    onSuccess: (d) => after(d, t('synced')), onError: (e) => toast.error(errorMessage(e)),
  });
  const unlink = useMutation({
    mutationFn: (id: string) => api.del<SpaceGuestGroupDTO[]>(`/spaces/${space.id}/guest-groups/${id}`),
    onSuccess: (d) => after(d, t('unlinked')), onError: (e) => toast.error(errorMessage(e)),
  });
  if (!space.canManage) return null;
  const rows = links.data ?? [];
  return (
    <Card className="p-4">
      <div className="mb-1 flex items-center gap-2"><UsersRound className="h-4 w-4 text-fg-subtle" /><h3 className="text-sm font-medium">{t('heading')}</h3></div>
      <p className="mb-3 text-xs text-fg-muted">{t('intro')}</p>
      {links.isLoading ? <Skeleton className="h-10" /> : rows.length === 0 ? <p className="mb-3 text-xs text-fg-subtle">{t('none')}</p> : (
        <ul className="mb-3 divide-y divide-border rounded-md border border-border text-ui">
          {rows.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 truncate">{l.groupName}</span>
              {l.scim && <Badge tone="accent">SCIM</Badge>}
              <Badge>@{l.externalDomain}</Badge>
              <span className="text-xs text-fg-muted">{t('provisioned', { n: l.provisionedCount })}</span>
              {l.skipped.length > 0 && <span className="text-xs text-fg-subtle" title={l.skipped.map((s) => `${s.email}: ${s.reason}`).join('\n')}>{t('skipped', { n: l.skipped.length })}</span>}
              {admin && (
                <>
                  <Button size="sm" variant="ghost" aria-label={t('sync')} disabled={sync.isPending} onClick={() => sync.mutate(l.id)}><RefreshCw className="h-3.5 w-3.5" /></Button>
                  <Button size="sm" variant="ghost" aria-label={t('unlink')} disabled={unlink.isPending} onClick={() => unlink.mutate(l.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {admin ? (
        <form method="post" className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (groupId && domain.trim()) link.mutate(); }}>
          <Field label={t('group')} htmlFor="gg-group" className="min-w-[200px] flex-1">
            <Select id="gg-group" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              <option value="">{t('pickGroup')}</option>
              {(groups.data ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}{g.readOnly ? ' (SCIM)' : ''}</option>)}
            </Select>
          </Field>
          <Field label={t('domain')} htmlFor="gg-domain" className="min-w-[180px] flex-1">
            <Input id="gg-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="client.com" />
          </Field>
          <Button type="submit" loading={link.isPending} disabled={!groupId || !domain.trim()}>{t('link')}</Button>
        </form>
      ) : <p className="text-xs text-fg-subtle">{t('adminsOnly')}</p>}
    </Card>
  );
}
