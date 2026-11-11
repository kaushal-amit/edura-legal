'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Play, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { IntakeMemberDTO, IntakePriorityLevel, IntakeRequestDetailDTO, IntakeRequestStatus } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import {
  OPEN_STATUS_OPTIONS, PRIORITY_LABEL, PRIORITY_TONE, ROUTE_LABEL, STATUS_LABEL, STATUS_TONE, dateInputToIso,
  fmtDate, fmtDateTime, isoToDateInput, slaLabel,
} from './format';
import { useIntakeMembers, useIntakeTypes } from './hooks';

export function RequestPanel({ detail }: { detail: IntakeRequestDetailDTO }) {
  const qc = useQueryClient();
  const members = useIntakeMembers(detail.canManage);
  const types = useIntakeTypes(detail.canManage);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveDraft, setResolveDraft] = useState('');
  const team = detail.canManage;
  const closed = detail.status === 'resolved' || detail.status === 'closed';
  const sla = slaLabel(detail.slaDueAt, detail.slaBreached);

  const patch = async (body: Record<string, unknown>, done: string) => {
    try {
      await api.patch(`/intake/requests/${detail.id}`, body);
      toast.success(done);
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not update the request');
    }
  };

  const runAction = async (path: string, done: string) => {
    try {
      await api.post(path);
      toast.success(done);
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'The action could not be started');
    }
  };

  return (
    <aside aria-label="Request details" className="space-y-4">
      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Status</h2>
          <Badge tone={STATUS_TONE[detail.status]}>{STATUS_LABEL[detail.status]}</Badge>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
          <dt className="text-fg-muted">Requester</dt>
          <dd className="min-w-0">
            <span className="block truncate">{detail.requesterName}</span>
            {team && detail.requesterEmail && <span className="block truncate text-xs text-fg-subtle">{detail.requesterEmail}</span>}
          </dd>
          <dt className="text-fg-muted">Type</dt>
          <dd>{detail.typeName ?? 'Not set'}</dd>
          <dt className="text-fg-muted">Channel</dt>
          <dd className="capitalize">{detail.channel === 'portal' ? 'Public portal' : detail.channel}</dd>
          <dt className="text-fg-muted">Received</dt>
          <dd>{fmtDateTime(detail.createdAt)}</dd>
          <dt className="text-fg-muted">Target</dt>
          <dd>
            {sla ? <span className={detail.slaBreached ? 'text-negative' : undefined}>{sla}</span> : 'No target set'}
            {detail.escalatedAt && <span className="block text-xs text-negative">Escalated {fmtDateTime(detail.escalatedAt)}</span>}
          </dd>
          <dt className="text-fg-muted">Priority</dt>
          <dd><Badge tone={PRIORITY_TONE[detail.priority]}>{PRIORITY_LABEL[detail.priority]}</Badge></dd>
          {!team && (
            <>
              <dt className="text-fg-muted">Owner</dt>
              <dd>{detail.assigneeName ?? 'Not yet assigned'}</dd>
            </>
          )}
        </dl>

        {team && (
          <div className="mt-4 grid gap-3 border-t border-border pt-4">
            <Field label="Status" htmlFor="intake-status">
              <Select id="intake-status" value={detail.status} disabled={closed}
                onChange={(e) => void patch({ status: e.target.value as IntakeRequestStatus }, 'Status updated')}>
                {closed && <option value={detail.status}>{STATUS_LABEL[detail.status]}</option>}
                {!closed && (OPEN_STATUS_OPTIONS.includes(detail.status) ? OPEN_STATUS_OPTIONS : [...OPEN_STATUS_OPTIONS, detail.status]).map((s) => (
                  <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Priority" htmlFor="intake-priority">
              <Select id="intake-priority" value={detail.priority}
                onChange={(e) => void patch({ priority: e.target.value as IntakePriorityLevel }, 'Priority updated')}>
                {(Object.keys(PRIORITY_LABEL) as IntakePriorityLevel[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
              </Select>
            </Field>
            <Field label="Assignee" htmlFor="intake-assignee">
              <Select id="intake-assignee" value={detail.assigneeId ?? ''}
                onChange={(e) => void patch({ assigneeId: e.target.value || null }, 'Assignee updated')}>
                <option value="">Unassigned</option>
                {(members.data ?? []).map((m: IntakeMemberDTO) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label="Reviewer" htmlFor="intake-reviewer" hint="Gets the draft for sign-off.">
              <Select id="intake-reviewer" value={detail.reviewerId ?? ''}
                onChange={(e) => void patch({ reviewerId: e.target.value || null }, 'Reviewer updated')}>
                <option value="">No reviewer</option>
                {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label="Type" htmlFor="intake-type">
              <Select id="intake-type" value={detail.typeId ?? ''}
                onChange={(e) => void patch({ typeId: e.target.value || null }, 'Type updated')}>
                <option value="">No type</option>
                {(types.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <Field label="Due date" htmlFor="intake-due" hint="Leave empty to use the type's turnaround.">
              <Input id="intake-due" type="date" value={isoToDateInput(detail.dueAt)}
                onChange={(e) => void patch({ dueAt: dateInputToIso(e.target.value) }, 'Due date updated')} />
            </Field>
          </div>
        )}

        {team && !closed && (
          <div className="mt-4 border-t border-border pt-4">
            <Button className="w-full" onClick={() => { setResolveDraft(detail.draftResolution ?? ''); setResolveOpen(true); }}>
              Resolve request
            </Button>
          </div>
        )}
      </Card>

      {team && detail.triage && (
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium">AI triage</h2>
            <Button size="sm" variant="ghost" onClick={() => void runAction(`/intake/requests/${detail.id}/triage`, 'Triage queued')} aria-label="Run triage again">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />Again
            </Button>
          </div>
          <p className="text-sm leading-relaxed">{detail.triage.summary}</p>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            <dt className="text-fg-muted">Suggested type</dt>
            <dd>{detail.triage.suggestedTypeName ?? 'None'}</dd>
            <dt className="text-fg-muted">Rule matched</dt>
            <dd>{detail.triage.ruleName ?? 'None'}</dd>
            <dt className="text-fg-muted">Triaged</dt>
            <dd>{fmtDateTime(detail.triage.triagedAt)}</dd>
          </dl>
          {detail.triage.riskFlags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Risk flags">
              {detail.triage.riskFlags.map((f) => <Badge key={f} tone="caution">{f}</Badge>)}
            </div>
          )}
          {detail.triage.missingDetails.length > 0 && (
            <div className="mt-3">
              <div className="text-xs font-medium text-fg-muted">Still missing</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
                {detail.triage.missingDetails.map((q) => <li key={q}>{q}</li>)}
              </ul>
            </div>
          )}
        </Card>
      )}

      {team && (
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium">Routing</h2>
            {detail.route && (
              <Button size="sm" variant="secondary" onClick={() => void runAction(`/intake/requests/${detail.id}/route`, 'Route started')} aria-label="Run the route now">
                <Play className="h-3.5 w-3.5" aria-hidden />Run now
              </Button>
            )}
          </div>
          <p className="text-sm">{detail.route ? ROUTE_LABEL[detail.route.kind] : 'Not routed yet'}{detail.route?.autoRun ? ' · starts automatically' : ''}</p>
          <ul className="mt-2 space-y-1 text-sm">
            {detail.links.agentRunId && <li><Link className="underline-offset-2 hover:underline" href={`/agents/${detail.links.agentRunId}`}>Agent run</Link></li>}
            {detail.links.contractId && <li><Link className="underline-offset-2 hover:underline" href={`/contracts/${detail.links.contractId}`}>Contract review</Link></li>}
            {detail.links.matterId && <li><Link className="underline-offset-2 hover:underline" href={`/matters/${detail.links.matterId}`}>Matter</Link></li>}
          </ul>
        </Card>
      )}

      {team && detail.draftResolution && !closed && (
        <Card className="p-4">
          <h2 className="mb-2 text-sm font-medium">Draft from the agent</h2>
          <p className="mb-2 text-xs text-fg-subtle">Review before you send. Nothing goes to the requester until you resolve the request.</p>
          <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-2 p-3 text-sm leading-relaxed">{detail.draftResolution}</div>
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => { setResolveDraft(detail.draftResolution ?? ''); setResolveOpen(true); }}>
            Use as resolution
          </Button>
        </Card>
      )}

      {detail.resolution && (
        <Card className="p-4">
          <h2 className="mb-2 text-sm font-medium">Resolution</h2>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{detail.resolution}</p>
          {detail.resolvedAt && <p className="mt-2 text-xs text-fg-subtle">Sent {fmtDate(detail.resolvedAt)}</p>}
        </Card>
      )}

      {detail.fields.length > 0 && (
        <Card className="p-4">
          <h2 className="mb-2 text-sm font-medium">Details given</h2>
          <dl className="space-y-2 text-sm">
            {detail.fields.filter((f) => f.type !== 'file').map((f) => {
              const v = detail.answers[f.key];
              const shown = typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v === undefined || v === '' ? '—' : String(v);
              return (
                <div key={f.key}>
                  <dt className="text-xs text-fg-muted">{f.label}</dt>
                  <dd className="whitespace-pre-wrap break-words">{shown}</dd>
                </div>
              );
            })}
          </dl>
        </Card>
      )}

      <Card className="p-4">
        <h2 className="mb-2 text-sm font-medium">Attachments</h2>
        {detail.attachments.length === 0 ? (
          <p className="text-sm text-fg-muted">None attached.</p>
        ) : (
          <ul className="space-y-1.5">
            {detail.attachments.map((a) => (
              <li key={a.id}>
                <a href={api.url(`/files/${a.id}/content`)} className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2 text-sm hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <span className="min-w-0 truncate">{a.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-fg-subtle">{formatBytes(a.sizeBytes)}<Download className="h-3.5 w-3.5" aria-hidden /></span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {team && <ResolveDialog open={resolveOpen} onOpenChange={setResolveOpen} requestId={detail.id} initial={resolveDraft} />}
    </aside>
  );
}

function ResolveDialog({ open, onOpenChange, requestId, initial }: { open: boolean; onOpenChange: (v: boolean) => void; requestId: string; initial: string }) {
  const qc = useQueryClient();
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    if (!text.trim()) { setErr('Write the resolution the requester will read'); return; }
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/intake/requests/${requestId}/resolve`, { resolution: text.trim() });
      toast.success('Request resolved and the requester notified');
      await qc.invalidateQueries({ queryKey: ['intake'] });
      onOpenChange(false);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'The request could not be resolved');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (v) setText(initial); }}>
      <DialogContent title="Resolve request" description="This is what the requester sees on their status page or in their notifications.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label="Resolution" htmlFor="intake-resolution">
            <Textarea id="intake-resolution" rows={8} value={text} onChange={(e) => setText(e.target.value)} maxLength={10000} />
          </Field>
          {err && <p role="alert" className="text-sm text-negative">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={busy}>Send and resolve</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

