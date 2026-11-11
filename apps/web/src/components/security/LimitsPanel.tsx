'use client';
// Phase 5 — usage limits per workspace, user or feature, with current usage against each limit.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Trash2 } from 'lucide-react';
import type { CreateUsageLimitInput, UsageLimitDTO, UsageLimitsResponseDTO, UsageLimitScope } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';
import { Meter, fmtDateTime, fmtNumber, fmtUsd, td, th } from './shared';

function NewLimit({ data, onDone }: { data: UsageLimitsResponseDTO; onDone: () => void }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<UsageLimitScope>('workspace');
  const [subject, setSubject] = useState('');
  const [period, setPeriod] = useState<'day' | 'month'>('month');
  const [tokens, setTokens] = useState('');
  const [cost, setCost] = useState('');
  const [action, setAction] = useState<'warn' | 'block'>('block');
  const create = useMutation({
    mutationFn: () => api.post<UsageLimitDTO>('/security/limits', {
      scope, subject: scope === 'workspace' ? null : subject, period, action, enabled: true,
      maxTokens: tokens ? Math.round(Number(tokens)) : null, maxCostUsd: cost ? Number(cost) : null,
    } satisfies CreateUsageLimitInput),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['security', 'limits'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success('Limit added'); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = (tokens || cost) && (scope === 'workspace' || subject);
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Applies to" htmlFor="ls"><Select id="ls" value={scope} onChange={(e) => { setScope(e.target.value as UsageLimitScope); setSubject(''); }}>
          <option value="workspace">The whole workspace</option><option value="user">One person</option><option value="feature">One feature</option>
        </Select></Field>
        {scope === 'user' && <Field label="Person" htmlFor="lu"><Select id="lu" value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">Choose…</option>{data.members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}</Select></Field>}
        {scope === 'feature' && <Field label="Feature" htmlFor="lf"><Select id="lf" value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">Choose…</option>{data.features.map((f) => <option key={f} value={f}>{f}</option>)}</Select></Field>}
        <Field label="Period" htmlFor="lp"><Select id="lp" value={period} onChange={(e) => setPeriod(e.target.value as 'day' | 'month')}><option value="day">Per day (UTC)</option><option value="month">Per month (UTC)</option></Select></Field>
        <Field label="When reached" htmlFor="la"><Select id="la" value={action} onChange={(e) => setAction(e.target.value as 'warn' | 'block')}><option value="block">Block new AI requests</option><option value="warn">Warn admins only</option></Select></Field>
        <Field label="Max tokens" htmlFor="lt" hint="Input + output tokens."><Input id="lt" type="number" min={1} value={tokens} onChange={(e) => setTokens(e.target.value)} placeholder="e.g. 5000000" /></Field>
        <Field label="Max cost (USD, estimated)" htmlFor="lc" hint="Estimated from list prices per tier."><Input id="lc" type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="e.g. 250" /></Field>
      </div>
      <div className="flex justify-end"><Button type="submit" disabled={!valid} loading={create.isPending}>Add limit</Button></div>
    </form>
  );
}

export function LimitsPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'limits'], queryFn: () => api.get<UsageLimitsResponseDTO>('/security/limits'), refetchInterval: 60_000 });
  const [open, setOpen] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['security', 'limits'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); };
  const toggle = useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch(`/security/limits/${id}`, { enabled }), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/security/limits/${id}`), onSuccess: () => { refresh(); toast.success('Limit removed'); }, onError: (e) => toast.error(errorMessage(e)) });

  return (
    <section>
      <SectionHeading
        title="Usage limits"
        description="Checked before every AI call, counted from recorded usage. A blocking limit returns a clear error with the time it resets; admins are notified once per period."
        actions={q.data && <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> Add limit</Button>}
      />
      {q.isLoading ? <Skeleton className="h-40 rounded-lg" /> : q.isError || !q.data ? (
        <EmptyState title="Limits could not be loaded" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>Retry</Button>} />
      ) : !q.data.limits.length ? (
        <EmptyState title="No usage limits" description="Cap tokens or estimated cost per day or month for the workspace, a person or a feature." action={<Button onClick={() => setOpen(true)}>Add limit</Button>} />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead className="border-b border-border"><tr><th className={th}>Scope</th><th className={th}>Limit</th><th className={th}>Used this period</th><th className={th}>Resets</th><th className={th}>On</th><th className={th}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {q.data.limits.map((l) => (
                <tr key={l.id} className="border-b border-border last:border-0">
                  <td className={td}>
                    <div className="font-medium">{l.scope === 'workspace' ? 'Workspace' : l.subjectLabel}</div>
                    <div className="text-xs text-fg-subtle">{l.scope === 'workspace' ? '' : l.scope === 'user' ? 'person' : 'feature'} · per {l.period}</div>
                  </td>
                  <td className={td}>
                    <div>{[l.maxTokens != null ? `${fmtNumber(l.maxTokens)} tokens` : null, l.maxCostUsd != null ? fmtUsd(l.maxCostUsd) : null].filter(Boolean).join(' / ')}</div>
                    <Badge tone={l.action === 'block' ? 'caution' : 'neutral'}>{l.action === 'block' ? 'blocks' : 'warns'}</Badge>
                  </td>
                  <td className={td}>
                    <Meter ratio={l.ratio} label={`${fmtNumber(l.usage.tokens)} tokens · ${fmtUsd(l.usage.costUsd)}${l.exceeded ? ' · reached' : ` · ${Math.round(l.ratio * 100)}%`}`} />
                  </td>
                  <td className={`${td} whitespace-nowrap text-fg-muted`}>{fmtDateTime(l.usage.resetAt)}</td>
                  <td className={td}><Switch checked={l.enabled} onCheckedChange={(v) => toggle.mutate({ id: l.id, enabled: v })} aria-label="Enabled" /></td>
                  <td className={td}><Button variant="ghost" size="icon" aria-label="Remove limit" onClick={() => remove.mutate(l.id)}><Trash2 className="h-4 w-4" /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Add a usage limit" className="max-w-xl">
          {q.data && <NewLimit data={q.data} onDone={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}
