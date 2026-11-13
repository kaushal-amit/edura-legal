'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Download, Play, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { IntakeMemberDTO, IntakePriorityLevel, IntakeRequestDetailDTO, IntakeRequestStatus } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, Field, Input, Select, StatusDot, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import {
  OPEN_STATUS_OPTIONS, PRIORITY_LABEL, PRIORITY_TONE, STATUS_TONE, dateInputToIso,
  fmtDate, fmtDateTime, isoToDateInput, slaLabel,
} from './format';
import { useIntakeMembers, useIntakeTypes } from './hooks';
import { NeededBy } from './IntakeP13'; // Phase 13 — L1

export function RequestPanel({ detail }: { detail: IntakeRequestDetailDTO }) {
  const t = useTranslations('intake.panel');
  const ti = useTranslations('intake');
  const qc = useQueryClient();
  const members = useIntakeMembers(detail.canManage);
  const types = useIntakeTypes(detail.canManage);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolveDraft, setResolveDraft] = useState('');
  const team = detail.canManage;
  const closed = detail.status === 'resolved' || detail.status === 'closed';
  const sla = slaLabel(detail.slaDueAt, detail.slaBreached);

  // Optimistic: the detail shows the new value at once and is restored if the API refuses it.
  const patch = async (body: Record<string, unknown>, done: string) => {
    const key = ['intake', 'request', detail.id];
    await qc.cancelQueries({ queryKey: key });
    const prev = qc.getQueryData<IntakeRequestDetailDTO>(key);
    qc.setQueryData<IntakeRequestDetailDTO>(key, (d) => (d ? { ...d, ...body } : d));
    try {
      await api.patch(`/intake/requests/${detail.id}`, body);
      toast.success(done);
    } catch (e) {
      if (prev) qc.setQueryData(key, prev);
      toast.error(e instanceof ApiError ? e.message : t('updateFailed'));
    } finally {
      await qc.invalidateQueries({ queryKey: ['intake'] });
    }
  };

  const runAction = async (path: string, done: string) => {
    try {
      await api.post(path);
      toast.success(done);
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('actionFailed'));
    }
  };

  return (
    <aside aria-label={t('requestDetails')} className="space-y-4">
      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-display text-base">{t('status')}</h2>
          <StatusDot tone={STATUS_TONE[detail.status]} label={ti('status.' + detail.status)} />
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
          <dt className="text-fg-muted">{t('requester')}</dt>
          <dd className="min-w-0">
            <span className="block truncate">{detail.requesterName}</span>
            {team && detail.requesterEmail && <span className="block truncate text-xs text-fg-subtle">{detail.requesterEmail}</span>}
          </dd>
          <dt className="text-fg-muted">{t('type')}</dt>
          <dd>{detail.typeName ?? t('notSet')}</dd>
          <dt className="text-fg-muted">{t('channel')}</dt>
          <dd className="capitalize">{detail.channel === 'portal' ? t('publicPortal') : detail.channel}</dd>
          <dt className="text-fg-muted">{t('received')}</dt>
          <dd>{fmtDateTime(detail.createdAt)}</dd>
          <dt className="text-fg-muted">{t('target')}</dt>
          <dd>
            {sla ? <span className={detail.slaBreached ? 'text-negative' : undefined}>{sla}</span> : t('noTarget')}
            {detail.escalatedAt && <span className="block text-xs text-negative">{t('escalated', { when: fmtDateTime(detail.escalatedAt) })}</span>}
            {detail.neededBy && <NeededBy neededBy={detail.neededBy} conflict={detail.neededByConflict} className="mt-0.5 flex text-xs" />}
          </dd>
          <dt className="text-fg-muted">{t('priority')}</dt>
          <dd><Badge variant="dot" tone={PRIORITY_TONE[detail.priority]}>{ti('priority.' + detail.priority)}</Badge></dd>
          {!team && (
            <>
              <dt className="text-fg-muted">{t('owner')}</dt>
              <dd>{detail.assigneeName ?? t('notAssigned')}</dd>
            </>
          )}
        </dl>

        {team && (
          <div className="mt-4 grid gap-3 border-t border-border pt-4">
            <Field label={t('status')} htmlFor="intake-status">
              <Select id="intake-status" value={detail.status} disabled={closed}
                onChange={(e) => void patch({ status: e.target.value as IntakeRequestStatus }, t('statusUpdated'))}>
                {closed && <option value={detail.status}>{ti('status.' + detail.status)}</option>}
                {!closed && (OPEN_STATUS_OPTIONS.includes(detail.status) ? OPEN_STATUS_OPTIONS : [...OPEN_STATUS_OPTIONS, detail.status]).map((s) => (
                  <option key={s} value={s}>{ti('status.' + s)}</option>
                ))}
              </Select>
            </Field>
            <Field label={t('priority')} htmlFor="intake-priority">
              <Select id="intake-priority" value={detail.priority}
                onChange={(e) => void patch({ priority: e.target.value as IntakePriorityLevel }, t('priorityUpdated'))}>
                {(Object.keys(PRIORITY_LABEL) as IntakePriorityLevel[]).map((p) => <option key={p} value={p}>{ti('priority.' + p)}</option>)}
              </Select>
            </Field>
            <Field label={t('assignee')} htmlFor="intake-assignee">
              <Select id="intake-assignee" value={detail.assigneeId ?? ''}
                onChange={(e) => void patch({ assigneeId: e.target.value || null }, t('assigneeUpdated'))}>
                <option value="">{t('unassigned')}</option>
                {(members.data ?? []).map((m: IntakeMemberDTO) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label={t('reviewer')} htmlFor="intake-reviewer" hint={t('reviewerHint')}>
              <Select id="intake-reviewer" value={detail.reviewerId ?? ''}
                onChange={(e) => void patch({ reviewerId: e.target.value || null }, t('reviewerUpdated'))}>
                <option value="">{t('noReviewer')}</option>
                {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label={t('type')} htmlFor="intake-type">
              <Select id="intake-type" value={detail.typeId ?? ''}
                onChange={(e) => void patch({ typeId: e.target.value || null }, t('typeUpdated'))}>
                <option value="">{t('noType')}</option>
                {(types.data ?? []).map((ty) => <option key={ty.id} value={ty.id}>{ty.name}</option>)}
              </Select>
            </Field>
            <Field label={t('dueDate')} htmlFor="intake-due" hint={t('dueDateHint')}>
              <Input id="intake-due" type="date" value={isoToDateInput(detail.dueAt)}
                onChange={(e) => void patch({ dueAt: dateInputToIso(e.target.value) }, t('dueDateUpdated'))} />
            </Field>
          </div>
        )}

        {team && !closed && (
          <div className="mt-4 border-t border-border pt-4">
            <Button className="w-full" onClick={() => { setResolveDraft(detail.draftResolution ?? ''); setResolveOpen(true); }}>
              {t('resolveRequest')}
            </Button>
          </div>
        )}
      </Card>

      {team && detail.triage && (
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="font-display text-base">{t('aiTriage')}</h2>
            <Button size="sm" variant="ghost" onClick={() => void runAction(`/intake/requests/${detail.id}/triage`, t('triageQueued'))} aria-label={t('runTriageAgain')}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />{t('again')}
            </Button>
          </div>
          <p className="text-sm leading-relaxed">{detail.triage.summary}</p>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            <dt className="text-fg-muted">{t('suggestedType')}</dt>
            <dd>{detail.triage.suggestedTypeName ?? t('none')}</dd>
            <dt className="text-fg-muted">{t('ruleMatched')}</dt>
            <dd>{detail.triage.ruleName ?? t('none')}</dd>
            <dt className="text-fg-muted">{t('triaged')}</dt>
            <dd>{fmtDateTime(detail.triage.triagedAt)}</dd>
          </dl>
          {detail.triage.riskFlags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5" aria-label={t('riskFlags')}>
              {detail.triage.riskFlags.map((f) => <Badge key={f} variant="dot" tone="caution">{f}</Badge>)}
            </div>
          )}
          {detail.triage.missingDetails.length > 0 && (
            <div className="mt-3">
              <div className="text-xs font-medium text-fg-muted">{t('stillMissing')}</div>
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
            <h2 className="font-display text-base">{t('routing')}</h2>
            {detail.route && (
              <Button size="sm" variant="secondary" onClick={() => void runAction(`/intake/requests/${detail.id}/route`, t('routeStarted'))} aria-label={t('runRouteNow')}>
                <Play className="h-3.5 w-3.5" aria-hidden />{t('runNow')}
              </Button>
            )}
          </div>
          <p className="text-sm">{detail.route ? ti('route.' + detail.route.kind) : t('notRouted')}{detail.route?.autoRun ? t('startsAutomatically') : ''}</p>
          <ul className="mt-2 space-y-1 text-sm">
            {detail.links.agentRunId && <li><Link className="underline-offset-2 hover:underline" href={`/agents/${detail.links.agentRunId}`}>{t('agentRun')}</Link></li>}
            {detail.links.contractId && <li><Link className="underline-offset-2 hover:underline" href={`/contracts/${detail.links.contractId}`}>{t('contractReview')}</Link></li>}
            {detail.links.matterId && <li><Link className="underline-offset-2 hover:underline" href={`/matters/${detail.links.matterId}`}>{t('matter')}</Link></li>}
          </ul>
        </Card>
      )}

      {team && detail.draftResolution && !closed && (
        <Card className="p-4">
          <h2 className="mb-2 font-display text-base">{t('draftFromAgent')}</h2>
          <p className="mb-2 text-xs text-fg-subtle">{t('draftHint')}</p>
          <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-2 p-3 text-sm leading-relaxed">{detail.draftResolution}</div>
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => { setResolveDraft(detail.draftResolution ?? ''); setResolveOpen(true); }}>
            {t('useAsResolution')}
          </Button>
        </Card>
      )}

      {detail.resolution && (
        <Card className="p-4">
          <h2 className="mb-2 font-display text-base">{t('resolution')}</h2>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{detail.resolution}</p>
          {detail.resolvedAt && <p className="mt-2 text-xs text-fg-subtle">{t('sent', { when: fmtDate(detail.resolvedAt) })}</p>}
        </Card>
      )}

      {detail.fields.length > 0 && (
        <Card className="p-4">
          <h2 className="mb-2 font-display text-base">{t('detailsGiven')}</h2>
          <dl className="space-y-2 text-sm">
            {detail.fields.filter((f) => f.type !== 'file').map((f) => {
              const v = detail.answers[f.key];
              const shown = typeof v === 'boolean' ? (v ? t('yes') : t('no')) : v === undefined || v === '' ? '—' : String(v);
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
        <h2 className="mb-2 font-display text-base">{t('attachments')}</h2>
        {detail.attachments.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('noneAttached')}</p>
        ) : (
          <ul className="space-y-1.5">
            {detail.attachments.map((a) => (
              <li key={a.id}>
                <a href={api.url(`/files/${a.id}/content`)} className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2 text-sm transition-colors hover:bg-surface-raised">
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

const resolveSchema = z.object({ resolution: z.string().trim().min(1).max(10000) });

function ResolveDialog({ open, onOpenChange, requestId, initial }: { open: boolean; onOpenChange: (v: boolean) => void; requestId: string; initial: string }) {
  const t = useTranslations('intake.panel');
  const qc = useQueryClient();
  const form = useZodForm(resolveSchema, { defaultValues: { resolution: initial } });
  useEffect(() => { if (open) form.reset({ resolution: initial }); }, [open, initial]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (v: z.output<typeof resolveSchema>) => {
    try {
      await api.post(`/intake/requests/${requestId}/resolve`, { resolution: v.resolution });
      toast.success(t('resolved'));
      await qc.invalidateQueries({ queryKey: ['intake'] });
      onOpenChange(false);
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : t('resolveFailed') });
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('resolveRequest')} description={t('resolveDesc')}>
        <Form form={form} className="space-y-4" onSubmit={submit}>
          <FormField form={form} name="resolution" label={t('resolution')} required>
            {(f) => <Textarea rows={8} maxLength={10000} autoFocus {...f} />}
          </FormField>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <SubmitButton form={form}>{t('sendResolve')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
