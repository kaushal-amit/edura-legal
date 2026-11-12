'use client';
// Phase 8 — W: run a text-based custom agent on the open email (body + attachment text), and, when a new message is being
// composed, a first-pass review of the draft before it is sent.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { AlertTriangle, Bot, CheckCircle2, Copy, Paperclip, RefreshCw, ShieldCheck } from 'lucide-react';
import type { AddinOutlookAgentRunDTO, AddinReviewDraftDTO, AddinWordAgentDTO } from '@edura/shared';
import { cn, formatBytes } from '@/lib/utils';
import { Badge, Button, Input, Select, Switch, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { addinApi, addinErrorMessage } from './api';
import { type OutlookEmail, readOutlookAttachment } from './outlook-host';
import { readOutlookCompose, setComposeBody, type ComposeDraft } from './outlook-compose';
import { AppliedLine, ContextPicker, contextFields, useAddinContext } from './p8-context';
import { DictationButton, appendPhrase } from './p8-dictation';
import { Notice, SectionTitle } from './ui';

const NO_CITES: never[] = [];

/** Read mode: custom agents on the open email. */
export function EmailAgentsSection({ data }: { data: OutlookEmail }) {
  const t = useTranslations('addinP8');
  const agents = useQuery({ queryKey: ['addin', 'outlook-agents'], queryFn: () => addinApi.get<AddinWordAgentDTO[]>('/addin/outlook/agents'), retry: false });
  const files = data.attachments.filter((a) => !a.isInline && !a.tooLarge && a.kind !== 'cloud');
  const [agentId, setAgentId] = useState('');
  const [task, setTask] = useState('');
  const [inputs, setInputs] = useState<Record<string, string | boolean>>({});
  const [withAttachments, setWithAttachments] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<AddinOutlookAgentRunDTO | null>(null);
  const agent = agents.data?.find((a) => a.id === agentId) ?? null;

  async function runAgent() {
    if (!agent) return;
    setBusy(true); setError(null);
    try {
      const form = new FormData();
      form.append('payload', JSON.stringify({ email: data.email, task, inputs }));
      const failed: string[] = [];
      if (withAttachments && data.canReadAttachments) {
        for (const a of files) {
          try { form.append('files', await readOutlookAttachment(a)); } catch { failed.push(a.name); }
        }
      }
      const r = await addinApi.form<AddinOutlookAgentRunDTO>(`/addin/outlook/agents/${agent.id}/run`, form);
      setOut({ ...r, attachmentsSkipped: [...failed.map((name) => ({ name, reason: t('agents.unreadable') })), ...r.attachmentsSkipped] });
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Nothing to show when the user has no runnable agents (the section would be empty noise).
  if (agents.isSuccess && !agents.data.length) return null;
  const shown = out?.markdown.replace(/\[\[p:(\d+)\]\]/g, ' [$1]') ?? '';

  return (
    <section aria-label={t('agents.title')}>
      <SectionTitle>{t('agents.title')}</SectionTitle>
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void runAgent(); }}>
        <Select value={agentId} onChange={(e) => { setAgentId(e.target.value); setInputs({}); setOut(null); }} aria-label={t('agents.choose')} className="h-8 text-xs" disabled={agents.isLoading}>
          <option value="">{agents.isLoading ? t('context.loading') : t('agents.choose')}</option>
          {(agents.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name} (@{a.handle})</option>)}
        </Select>
        {agent?.description && <p className="text-[12px] text-fg-muted">{agent.description}</p>}
        {agent?.inputs.map((f) => (
          <label key={f.key} className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-fg-muted">{f.label}{f.required ? ' *' : ''}</span>
            {f.type === 'checkbox' ? (
              <Switch checked={inputs[f.key] === true} onCheckedChange={(v) => setInputs((m) => ({ ...m, [f.key]: v }))} aria-label={f.label} />
            ) : f.type === 'select' ? (
              <Select value={String(inputs[f.key] ?? '')} onChange={(e) => setInputs((m) => ({ ...m, [f.key]: e.target.value }))} className="h-8 text-xs" aria-label={f.label}>
                <option value="" />
                {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            ) : f.type === 'textarea' ? (
              <Textarea value={String(inputs[f.key] ?? '')} onChange={(e) => setInputs((m) => ({ ...m, [f.key]: e.target.value }))} className="min-h-14 text-xs" aria-label={f.label} />
            ) : (
              <Input type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={String(inputs[f.key] ?? '')}
                onChange={(e) => setInputs((m) => ({ ...m, [f.key]: e.target.value }))} className="h-8 text-xs" aria-label={f.label} />
            )}
          </label>
        ))}
        {agent && (
          <>
            <Textarea value={task} onChange={(e) => setTask(e.target.value)} placeholder={t('agents.taskPlaceholder')} aria-label={t('agents.task')} className="min-h-14 text-[13px]" />
            <DictationButton onText={(p) => setTask((v) => appendPhrase(v, p))} />
            {files.length > 0 && (
              <label className="flex items-center gap-2 text-[12px]">
                <input type="checkbox" className="accent-[var(--accent)]" checked={withAttachments && data.canReadAttachments} disabled={!data.canReadAttachments} onChange={(e) => setWithAttachments(e.target.checked)} />
                <Paperclip className="h-3.5 w-3.5 text-fg-subtle" aria-hidden />
                {t('agents.withAttachments', { count: files.length })}
                <span className="text-fg-subtle">({formatBytes(files.reduce((n, f) => n + f.size, 0))})</span>
              </label>
            )}
            {files.length > 0 && !data.canReadAttachments && <Notice tone="warn">{t('agents.noAttachmentApi')}</Notice>}
          </>
        )}
        <Button type="submit" loading={busy} disabled={!agent}><Bot className="h-4 w-4" />{t('agents.run')}</Button>
      </form>
      {error && <Notice tone="error" className="mt-2">{error}</Notice>}
      {out && (
        <div className="mt-2 flex flex-col gap-2">
          <SectionTitle action={<Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(out.markdown.replace(/\s?\[\[p:\d+\]\]/g, '')).then(() => toast.success(t('agents.copied'))); }}><Copy className="h-3.5 w-3.5" />{t('agents.copy')}</Button>}>
            {out.agentName} · v{out.version}
          </SectionTitle>
          <div className="rounded-lg border border-border bg-surface p-2.5"><Markdown content={shown} citations={NO_CITES} onCite={() => undefined} className="text-[13px]" /></div>
          {out.attachmentsRead.length > 0 && <p className="text-[11.5px] text-fg-subtle">{t('agents.read', { names: out.attachmentsRead.join(', ') })}</p>}
          {out.attachmentsSkipped.length > 0 && <p className="text-[11.5px] text-caution">{t('agents.skipped', { names: out.attachmentsSkipped.map((s) => `${s.name} (${s.reason})`).join('; ') })}</p>}
          {out.passages.length > 0 && (
            <ol className="flex flex-col gap-1.5">
              {out.passages.map((p) => (
                <li key={p.index} className="flex items-start gap-2 rounded border border-border bg-surface-2 px-2 py-1.5 text-[11.5px]">
                  <span className="font-semibold text-fg-subtle">[{p.index}]</span>
                  <span className="line-clamp-2 flex-1">{p.text}</span>
                  <Badge className="shrink-0">{p.source}</Badge>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}

const SEVERITY: Record<'high' | 'medium' | 'low', { tone: 'negative' | 'caution' | 'neutral'; key: string }> = {
  high: { tone: 'negative', key: 'review.high' }, medium: { tone: 'caution', key: 'review.medium' }, low: { tone: 'neutral', key: 'review.low' },
};

/** Compose mode: a first-pass review of the draft being written. */
export function ComposeReviewSection() {
  const t = useTranslations('addinP8');
  const [ctx, setCtx] = useAddinContext('outlook');
  const [draft, setDraft] = useState<ComposeDraft | null>(null);
  const [focus, setFocus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<AddinReviewDraftDTO | null>(null);
  const [replaced, setReplaced] = useState(false);

  async function reload() {
    try { setDraft(await readOutlookCompose()); setError(null); } catch (e) { setError(addinErrorMessage(e)); }
  }
  useEffect(() => { void reload(); }, []);

  async function run() {
    setBusy(true); setError(null); setReplaced(false);
    try {
      const d = await readOutlookCompose();
      setDraft(d);
      if (!d) { setError(t('review.noDraft')); return; }
      setReview(await addinApi.post<AddinReviewDraftDTO>('/addin/outlook/review-draft', {
        email: d.email, attachmentNames: d.attachmentNames, instruction: focus.trim() || null, ...contextFields(ctx),
      }));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function useRevised() {
    if (!review?.revisedBody) return;
    try { await setComposeBody(review.revisedBody); setReplaced(true); toast.success(t('review.replaced')); } catch (e) { toast.error(addinErrorMessage(e)); }
  }

  return (
    <section aria-label={t('review.title')}>
      <SectionTitle action={<Button size="sm" variant="ghost" onClick={() => void reload()} aria-label={t('review.reload')}><RefreshCw className="h-3.5 w-3.5" /></Button>}>{t('review.title')}</SectionTitle>
      <div className="rounded-lg border border-border bg-surface p-2.5 text-[12.5px]">
        {draft
          ? <p className="truncate font-medium">{draft.email.subject || t('review.noSubject')}</p>
          : <p className="text-fg-muted">{t('review.noDraft')}</p>}
        {draft && (
          <p className="mt-0.5 text-[11.5px] text-fg-muted">
            {draft.email.to.length ? t('review.to', { to: draft.email.to.join(', ') }) : t('review.noRecipients')} · {t('review.attachments', { count: draft.attachmentNames.length })}
          </p>
        )}
      </div>
      <form className="mt-2 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <Input value={focus} onChange={(e) => setFocus(e.target.value)} placeholder={t('review.focus')} aria-label={t('review.focus')} className="h-8 text-xs" />
        <ContextPicker value={ctx} onChange={setCtx} />
        <Button type="submit" loading={busy}><ShieldCheck className="h-4 w-4" />{t('review.run')}</Button>
      </form>
      {error && <Notice tone="error" className="mt-2">{error}</Notice>}
      {review && (
        <div className="mt-2 flex flex-col gap-2">
          <div className={cn('flex items-start gap-2 rounded-md px-2.5 py-2 text-[12.5px]', review.readyToSend ? 'bg-positive-soft text-positive' : 'bg-caution-soft text-caution')} role="status">
            {review.readyToSend ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
            <div>
              <p className="font-semibold">{review.readyToSend ? t('review.ready') : t('review.notReady')}</p>
              <p className="mt-0.5">{review.summary}</p>
            </div>
          </div>
          <AppliedLine applied={review.applied} />
          <ol className="flex flex-col gap-1.5">
            {review.issues.map((i, n) => (
              <li key={n} className="rounded-lg border border-border bg-surface p-2.5">
                <div className="mb-1 flex items-center gap-1.5">
                  <Badge tone={SEVERITY[i.severity].tone}>{t(SEVERITY[i.severity].key)}</Badge>
                  <Badge>{t(`review.cat.${i.category}`)}</Badge>
                </div>
                <p className="text-[12.5px] leading-snug">{i.message}</p>
                {i.quote && <blockquote className="mt-1 border-l-2 border-border pl-2 text-[12px] text-fg-muted">{i.quote}</blockquote>}
                {i.suggestion && <p className="mt-1 text-[12px] text-fg-muted">{i.suggestion}</p>}
              </li>
            ))}
          </ol>
          {review.revisedBody && (
            <div className="rounded-lg border border-border bg-surface p-2.5">
              <p className="mb-1 text-[11.5px] font-semibold text-fg-subtle">{t('review.revised')}</p>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[12.5px]">{review.revisedBody}</p>
              <Button size="sm" className="mt-2" onClick={() => void useRevised()} disabled={replaced}>{replaced ? t('review.replacedShort') : t('review.useRevised')}</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
