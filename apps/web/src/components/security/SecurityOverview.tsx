'use client';
// Phase 5 — Security dashboard: posture at a glance and the last 30 days of security events.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { SECURITY_EVENT_CATEGORIES, type SecurityDashboardDTO, type SecurityEventCategory, type SecurityEventDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Card, EmptyState, Select, Skeleton } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';
import { ToneBadge, fmtDateTime, td, th } from './shared';

const CATEGORY_LABEL: Record<SecurityEventCategory, string> = {
  failed_login: 'Failed logins', permission: 'Permission changes', share: 'Shares', addin: 'Add-in pairings',
  dlp: 'DLP hits', limit: 'Limit hits', key: 'Key events', config: 'Security settings',
};

function describe(e: SecurityEventDTO): string {
  const m = e.metadata as Record<string, unknown>;
  if (e.action === 'security.dlp_hit') {
    const counts = { ...(m.counts as Record<string, number> ?? {}), ...(m.sourceCounts as Record<string, number> ?? {}) };
    return `${String(m.outcome ?? '')} · ${Object.entries(counts).map(([k, v]) => `${v} ${k.replace(/^custom:/, '')}`).join(', ')}${m.feature ? ` · ${String(m.feature)}` : ''}`;
  }
  if (e.action === 'security.limit_hit') return `${String(m.scope)} ${String(m.period)} limit (${String(m.action)})`;
  if (e.action === 'security.key_revoke') return m.detected ? 'Customer key revoked or unreachable (detected)' : 'Customer key revoked';
  if (typeof m.op === 'string') return m.op;
  return e.resourceType ? `${e.resourceType}` : '';
}

export function SecurityOverview() {
  const q = useQuery({ queryKey: ['security', 'overview'], queryFn: () => api.get<SecurityDashboardDTO>('/security/overview'), refetchInterval: 60_000 });
  const [cat, setCat] = useState<SecurityEventCategory | ''>('');
  const events = useQuery({
    queryKey: ['security', 'events', cat],
    queryFn: () => api.get<SecurityEventDTO[]>(`/security/events?days=30&limit=100${cat ? `&category=${cat}` : ''}`),
    enabled: !!cat,
  });

  if (q.isLoading) return <Skeleton className="h-96 rounded-lg" />;
  if (q.isError || !q.data) {
    return <EmptyState title="The security dashboard could not be loaded" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>Retry</Button>} />;
  }
  const d = q.data;
  const max = Math.max(1, ...d.daily.map((x) => x.total));
  const rows = cat ? events.data ?? [] : d.recent;

  return (
    <div className="flex flex-col gap-6">
      <section>
        <SectionHeading title="Security posture" description="Identity, encryption, residency, data-loss prevention, export and limits for this workspace." />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {d.status.map((s) => (
            <Card key={s.id} className="flex flex-col gap-1.5 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-fg-muted">{s.label}</span>
                <ToneBadge tone={s.tone}>{s.tone === 'ok' ? 'On' : s.tone === 'off' ? 'Off' : s.tone === 'warn' ? 'Check' : 'Problem'}</ToneBadge>
              </div>
              <span className="text-sm font-medium">{s.value}</span>
              {s.detail && <span className="line-clamp-2 break-words text-[11px] text-fg-subtle" title={s.detail}>{s.detail}</span>}
            </Card>
          ))}
        </div>
      </section>

      <section>
        <SectionHeading title="Last 30 days" description="Security-relevant audit events. DLP events record counts only, never the matched values." />
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {SECURITY_EVENT_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCat(cat === c ? '' : c)}
              aria-pressed={cat === c}
              className={`rounded-lg border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${cat === c ? 'border-accent bg-accent-soft' : 'border-border bg-surface hover:bg-surface-2'}`}
            >
              <div className="text-[11px] text-fg-muted">{CATEGORY_LABEL[c]}</div>
              <div className="font-display text-xl">{d.counts[c] ?? '—'}</div>
              {d.counts[c] === null && <div className="text-[10px] text-fg-subtle">not recorded yet</div>}
            </button>
          ))}
        </div>
        <Card className="mb-4 p-3">
          <div className="flex h-20 items-end gap-[3px]" aria-label="Security events per day, last 30 days" role="img">
            {d.daily.map((x) => (
              <div key={x.day} className="flex h-full flex-1 flex-col justify-end" title={`${x.day}: ${x.total} events, ${x.dlp} DLP`}>
                <div className="w-full rounded-t-sm bg-accent/70" style={{ height: `${(x.total / max) * 100}%`, minHeight: x.total ? 2 : 0 }} />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-fg-subtle"><span>{d.daily[0]?.day}</span><span>{d.daily[d.daily.length - 1]?.day}</span></div>
        </Card>

        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{cat ? CATEGORY_LABEL[cat] : 'Recent events'}</h3>
          <Select aria-label="Filter events" value={cat} onChange={(e) => setCat(e.target.value as SecurityEventCategory | '')} className="w-48">
            <option value="">Recent (all)</option>
            {SECURITY_EVENT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </Select>
        </div>
        {cat && events.isLoading ? <Skeleton className="h-40 rounded-lg" /> : rows.length === 0 ? (
          <EmptyState title="No events" description="Nothing in this category in the last 30 days." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px]">
              <thead className="border-b border-border"><tr><th className={th}>When</th><th className={th}>Event</th><th className={th}>Who</th><th className={th}>Detail</th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-b border-border last:border-0">
                    <td className={`${td} whitespace-nowrap text-fg-muted`}>{fmtDateTime(e.createdAt)}</td>
                    <td className={`${td} font-mono text-xs`}>{e.action}</td>
                    <td className={td}>{e.userName ?? <span className="text-fg-subtle">system</span>}</td>
                    <td className={`${td} text-fg-muted`}>{describe(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>
    </div>
  );
}
