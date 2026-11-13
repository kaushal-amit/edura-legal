'use client';
// Phase 13 — L1: intake fixes from the in-house walkthrough — AI messages to requesters wait for a lawyer (drafts),
// routing problems and attachment processing are shown to the team, the requester's "Needed by" date sits beside the
// SLA target, and admins choose which low-risk types may auto-reply.
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, CalendarClock, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { IntakeAgentDraftDTO, IntakePortalDTO, IntakeRequestDetailDTO } from '@edura/shared';
import { Badge, Button, Card, Checkbox, ErrorState, Label, Notice, SettingsSection, Skeleton, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtDate } from './format';
import { useIntakePortal, useIntakeTypes } from './hooks';

/** "Needed by 14 Nov 2026", in caution colour when it is earlier than the SLA target. */
export function NeededBy({ neededBy, conflict, className }: { neededBy: string | null; conflict: boolean; className?: string }) {
  const t = useTranslations('intake.p13');
  if (!neededBy) return null;
  return (
    <span className={cn('inline-flex items-center gap-1', conflict && 'font-medium text-caution', className)} title={conflict ? t('neededByConflict') : undefined}>
      <CalendarClock className="h-3 w-3 shrink-0" aria-hidden />
      {t('neededByShort', { date: fmtDate(`${neededBy}T12:00:00Z`) })}
      {conflict && <span className="sr-only"> ({t('neededByConflict')})</span>}
    </span>
  );
}

/** Notices for the legal team: attachments still being processed, routing that could not run. */
export function RequestNotices({ detail }: { detail: IntakeRequestDetailDTO }) {
  const t = useTranslations('intake.p13');
  return (
    <>
      {detail.awaitingAttachments && <Notice tone="info" title={t('awaitingTitle')}>{t('awaitingBody')}</Notice>}
      {detail.canManage && detail.routeProblem && <Notice tone="warning" title={t('routeProblemTitle')}>{detail.routeProblem}</Notice>}
    </>
  );
}

/** AI-written messages to the requester, held until a lawyer approves (optionally edited) or discards them. */
export function AgentDrafts({ detail }: { detail: IntakeRequestDetailDTO }) {
  const t = useTranslations('intake.p13');
  if (!detail.canManage || !detail.agentDrafts.length) return null;
  return (
    <section aria-labelledby="agent-drafts-title" className="space-y-3">
      <div>
        <h2 id="agent-drafts-title" className="font-display text-base">{t('draftsTitle')}</h2>
        <p className="text-xs text-fg-muted">{t('draftsHint')}</p>
      </div>
      {detail.agentDrafts.map((d) => <DraftCard key={d.id} requestId={detail.id} draft={d} />)}
    </section>
  );
}

function DraftCard({ requestId, draft }: { requestId: string; draft: IntakeAgentDraftDTO }) {
  const t = useTranslations('intake.p13');
  const qc = useQueryClient();
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState<'send' | 'discard' | null>(null);
  const act = async (op: 'approve' | 'discard') => {
    setBusy(op === 'approve' ? 'send' : 'discard');
    try {
      await api.post(`/intake/requests/${requestId}/agent-drafts/${draft.id}/${op}`, op === 'approve' && body.trim() !== draft.body ? { body: body.trim() } : {});
      toast.success(op === 'approve' ? t('draftSent') : t('draftDiscarded'));
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('draftFailed'));
    } finally {
      setBusy(null);
    }
  };
  const id = `draft-${draft.id}`;
  return (
    <Card className="space-y-3 border-dashed p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <Bot className="h-3.5 w-3.5" aria-hidden />
        <span>{t('draftFrom')}</span>
        <Badge tone={draft.kind === 'questions' ? 'caution' : 'neutral'}>{draft.kind === 'questions' ? t('kindQuestions') : t('kindUpdate')}</Badge>
      </div>
      <Label htmlFor={id} className="sr-only">{t('editDraft')}</Label>
      <Textarea id={id} rows={Math.min(8, Math.max(3, body.split('\n').length + 1))} value={body} maxLength={10000} onChange={(e) => setBody(e.target.value)} />
      {draft.kind === 'questions' && <p className="text-xs text-fg-subtle">{t('questionsEffect')}</p>}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" size="sm" loading={busy === 'discard'} disabled={!!busy} onClick={() => void act('discard')}>
          {busy !== 'discard' && <Trash2 className="h-3.5 w-3.5" aria-hidden />}{t('discard')}
        </Button>
        <Button size="sm" loading={busy === 'send'} disabled={!!busy || !body.trim()} onClick={() => void act('approve')}>
          {busy !== 'send' && <Send className="h-3.5 w-3.5" aria-hidden />}{t('approveSend')}
        </Button>
      </div>
    </Card>
  );
}

/** Settings → Intake: the request types whose AI messages may go out without approval (default none). */
export function AutoReplySettings() {
  const t = useTranslations('intake.p13');
  const portal = useIntakePortal();
  const types = useIntakeTypes();
  return (
    <SettingsSection title={t('autoTitle')} description={t('autoDescription')}>
      <Card className="p-4">
        {portal.isError || types.isError
          ? <ErrorState compact title={t('loadFailed')} onRetry={() => { void portal.refetch(); void types.refetch(); }} />
          : !portal.data || !types.data ? <Skeleton className="h-24 w-full" />
            : <AutoReplyForm portal={portal.data} types={types.data.filter((x) => x.active).map((x) => ({ id: x.id, name: x.name }))} />}
      </Card>
    </SettingsSection>
  );
}

function AutoReplyForm({ portal, types }: { portal: IntakePortalDTO; types: Array<{ id: string; name: string }> }) {
  const t = useTranslations('intake.p13');
  const qc = useQueryClient();
  const [ids, setIds] = useState<string[]>(portal.autoReplyTypeIds ?? []);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setIds(portal.autoReplyTypeIds ?? []); }, [portal.autoReplyTypeIds]);
  const dirty = [...ids].sort().join() !== [...(portal.autoReplyTypeIds ?? [])].sort().join();
  const save = async () => {
    setSaving(true);
    try {
      await api.put('/intake/portal', { enabled: portal.enabled, slug: portal.slug, title: portal.title, intro: portal.intro, allowedDomains: portal.allowedDomains, autoReplyTypeIds: ids });
      await qc.invalidateQueries({ queryKey: ['intake', 'portal'] });
      toast.success(t('autoSaved'));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('autoFailed'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-3">
      {types.length === 0 ? <p className="text-ui text-fg-muted">{t('noTypes')}</p> : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {types.map((ty) => (
            <li key={ty.id} className="flex items-center gap-2">
              <Checkbox id={`auto-${ty.id}`} checked={ids.includes(ty.id)} onCheckedChange={(v) => setIds((cur) => (v === true ? [...cur, ty.id] : cur.filter((x) => x !== ty.id)))} />
              <Label htmlFor={`auto-${ty.id}`} className="text-sm text-fg">{ty.name}</Label>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-fg-subtle">{ids.length ? t('autoOn', { count: ids.length }) : t('autoOff')}</p>
      <div className="flex justify-end">
        <Button size="sm" disabled={!dirty} loading={saving} onClick={() => void save()}>{t('autoSave')}</Button>
      </div>
    </div>
  );
}
