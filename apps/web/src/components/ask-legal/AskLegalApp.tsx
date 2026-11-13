'use client';
// Phase 13 — L1: /ask — the business user's Ask Legal. Mobile first: one column, large touch targets, no app shell.
// Ask a question (answers only from approved policies, with citations), or use a template (NDA, contract review), and
// follow anything sent to Legal.
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  ArrowRight, CheckCircle2, ChevronDown, CircleAlert, Download, FileSignature, FileText, Inbox, MessageCircleQuestion, Paperclip,
  Scale, Send, ShieldAlert, ThumbsDown, ThumbsUp, X,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  AskLegalCitationDTO, AskLegalPortalDTO, AskLegalQuestionDTO, AskLegalSourceTextDTO, IntakeMessageDTO, PublicIntakeRequestDTO,
} from '@edura/shared';
import {
  Badge, Button, Card, Dialog, DialogContent, EmptyState, ErrorState, Input, Notice, SegmentedControl, Select, Skeleton, Switch, Textarea,
  buttonVariants,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { AnswerText, CitationList, StatusBadge, pct } from './shared';

type Tab = 'ask' | 'nda' | 'review' | 'mine';
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export function AskLegalApp() {
  const t = useTranslations('askLegal.app');
  const portal = useQuery<AskLegalPortalDTO, ApiError>({ queryKey: ['ask-legal', 'portal'], queryFn: () => api.get('/ask-legal/portal'), retry: false });
  const [tab, setTab] = useState<Tab>('ask');

  if (portal.isLoading) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-9 w-2/3" /><Skeleton className="h-40 w-full" /></div>;
  if (portal.isError || !portal.data) return <ErrorState title={t('loadFailed')} onRetry={() => void portal.refetch()} />;
  const p = portal.data;
  if (!p.canUse) {
    return (
      <EmptyState icon={<Scale />} title={t('unavailableTitle')} description={t(`blocked.${p.blockedReason ?? 'disabled'}`)}
        action={p.portalPath ? <Link href={p.portalPath} className={buttonVariants({ variant: 'secondary' })}>{t('usePortal')}</Link> : undefined} />
    );
  }
  const tabs = [
    { value: 'ask' as const, label: t('tabAsk') },
    ...(p.templates.nda ? [{ value: 'nda' as const, label: t('tabNda') }] : []),
    ...(p.templates.contractReview ? [{ value: 'review' as const, label: t('tabReview') }] : []),
    { value: 'mine' as const, label: t('tabMine') },
  ];
  return (
    <div className="space-y-6">
      <header>
        <p className="eyebrow">{p.workspaceName}</p>
        <h1 className="mt-1 font-display text-3xl leading-tight">{p.title}</h1>
        {p.intro && <p className="mt-2 text-ui leading-relaxed text-fg-muted">{p.intro}</p>}
      </header>
      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <SegmentedControl aria-label={t('sections')} value={tab} onValueChange={(v) => setTab(v as Tab)} options={tabs} />
      </div>
      {tab === 'ask' && <AskPanel portal={p} onOpenMine={() => setTab('mine')} />}
      {tab === 'nda' && p.nda && <NdaPanel portal={p} onOpenMine={() => setTab('mine')} />}
      {tab === 'review' && <ReviewPanel onOpenMine={() => setTab('mine')} />}
      {tab === 'mine' && <MinePanel portal={p} />}
      <p className="flex items-start gap-2 rounded-md border border-border bg-surface-sunken px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{p.disclaimer}
      </p>
    </div>
  );
}

// ───────────── context fields (shared by Ask and Send to Legal) ─────────────

const contextShape = {
  department: z.string().trim().max(120),
  country: z.string().trim().max(120),
  counterparty: z.string().trim().max(200),
  contractValue: z.string().trim().regex(/^(\d+([.,]\d+)?)?$/, 'validation.number'),
  neededBy: z.string(),
};
type ContextForm = { department: string; country: string; counterparty: string; contractValue: string; neededBy: string };
const emptyContext: ContextForm = { department: '', country: '', counterparty: '', contractValue: '', neededBy: '' };
function contextPayload(v: ContextForm): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (v.department) out.department = v.department;
  if (v.country) out.country = v.country;
  if (v.counterparty) out.counterparty = v.counterparty;
  if (v.contractValue) out.contractValue = Number(v.contractValue.replace(',', '.'));
  if (v.neededBy) out.neededBy = v.neededBy;
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ContextFields({ form }: { form: any }) {
  const t = useTranslations('askLegal.app');
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField form={form} name="department" label={t('ctxDepartment')}>{(f) => <Input maxLength={120} placeholder={t('ctxDepartmentPh')} {...f} />}</FormField>
      <FormField form={form} name="country" label={t('ctxCountry')}>{(f) => <Input maxLength={120} {...f} />}</FormField>
      <FormField form={form} name="counterparty" label={t('ctxCounterparty')}>{(f) => <Input maxLength={200} {...f} />}</FormField>
      <FormField form={form} name="contractValue" label={t('ctxValue')}>{(f) => <Input inputMode="decimal" maxLength={16} {...f} />}</FormField>
      <FormField form={form} name="neededBy" label={t('ctxNeededBy')}>{(f) => <Input type="date" min={new Date().toISOString().slice(0, 10)} {...f} />}</FormField>
    </div>
  );
}

// ───────────── Ask ─────────────

const askSchema = z.object({ question: z.string().trim().min(5).max(2000), ...contextShape });

function AskPanel({ portal, onOpenMine }: { portal: AskLegalPortalDTO; onOpenMine: () => void }) {
  const t = useTranslations('askLegal.app');
  const qc = useQueryClient();
  const form = useZodForm(askSchema, { defaultValues: { question: '', ...emptyContext } });
  const [showContext, setShowContext] = useState(false);
  const [result, setResult] = useState<AskLegalQuestionDTO | null>(null);
  const submit = async (v: z.output<typeof askSchema>) => {
    try {
      const r = await api.post<AskLegalQuestionDTO>('/ask-legal/questions', { question: v.question, context: contextPayload(v) });
      setResult(r);
      await qc.invalidateQueries({ queryKey: ['ask-legal', 'mine'] });
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError && e.status === 429 ? t('tooMany') : errText(e, t('askFailed')) });
    }
  };
  return (
    <div className="space-y-5">
      <Card className="p-4 sm:p-5">
        <Form form={form} onSubmit={submit} className="space-y-4">
          <FormField form={form} name="question" label={t('questionLabel')} required hint={t('questionHint')}>
            {(f) => <Textarea rows={4} maxLength={2000} placeholder={t('questionPh')} className="text-base sm:text-ui" {...f} />}
          </FormField>
          <button type="button" aria-expanded={showContext} onClick={() => setShowContext((s) => !s)} className="inline-flex items-center gap-1 text-sm font-medium text-fg-muted hover:text-fg">
            <ChevronDown className={`h-4 w-4 transition-transform ${showContext ? 'rotate-180' : ''}`} aria-hidden />{t('addContext')}
          </button>
          {showContext && <ContextFields form={form} />}
          <FormRootError form={form} />
          <SubmitButton form={form} size="lg" className="w-full sm:w-auto"><MessageCircleQuestion className="h-4 w-4" aria-hidden />{t('ask')}</SubmitButton>
        </Form>
      </Card>
      {result && <AnswerCard q={result} onChange={setResult} onOpenMine={onOpenMine} />}
    </div>
  );
}

function AnswerCard({ q, onChange, onOpenMine }: { q: AskLegalQuestionDTO; onChange: (q: AskLegalQuestionDTO) => void; onOpenMine: () => void }) {
  const t = useTranslations('askLegal.app');
  const [highlight, setHighlight] = useState<number | null>(null);
  const [source, setSource] = useState<AskLegalCitationDTO | null>(null);
  const cite = (n: number) => { setHighlight(n); document.getElementById(`cite-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
  return (
    <Card className="space-y-4 p-4 sm:p-5" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusBadge q={q} />
        {q.status === 'answered' && (
          <span className="text-xs text-fg-muted">{t('confidence', { level: t(`conf.${q.confidence ?? 'low'}`), coverage: pct(q.coverage) })}</span>
        )}
      </div>
      {q.status === 'answered' && q.answer && (
        <>
          <AnswerText text={q.answer} onCite={cite} />
          <div>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('sources')}</h3>
            <CitationList citations={q.citations} onOpen={setSource} highlight={highlight} />
          </div>
          <Feedback q={q} onChange={onChange} />
        </>
      )}
      {q.status === 'not_covered' && <Notice tone="warning" title={t('notCoveredTitle')}>{q.reason === 'low_coverage' ? t('lowCoverage') : t('notCoveredBody')}</Notice>}
      {q.status === 'routed' && (
        <Notice tone="info" title={t('routedTitle')}>
          {q.matchedRule?.message || t('routedBody', { rule: q.matchedRule?.name ?? '' })}
        </Notice>
      )}
      {q.status === 'blocked' && <Notice tone="critical" title={t('blockedTitle')}>{t('blockedBody')}</Notice>}
      {q.request
        ? <SentNotice q={q} onOpenMine={onOpenMine} />
        : q.canSendToLegal && <SendToLegal q={q} answered={q.status === 'answered'} onSent={onChange} />}
      {source?.fileId && <SourceDialog fileId={source.fileId} title={source.title} quote={source.quote} onClose={() => setSource(null)} />}
    </Card>
  );
}

function SentNotice({ q, onOpenMine }: { q: AskLegalQuestionDTO; onOpenMine: () => void }) {
  const t = useTranslations('askLegal.app');
  return (
    <Notice tone="success" title={t('sentTitle', { ref: q.request!.reference })} action={<Button size="sm" variant="secondary" onClick={onOpenMine}>{t('track')}</Button>}>
      {t('sentBody')}
    </Notice>
  );
}

const sendSchema = z.object({ note: z.string().trim().max(4000), ...contextShape });

function SendToLegal({ q, answered, onSent }: { q: AskLegalQuestionDTO; answered: boolean; onSent: (q: AskLegalQuestionDTO) => void }) {
  const t = useTranslations('askLegal.app');
  const qc = useQueryClient();
  const [open, setOpen] = useState(!answered);
  const c = q.context ?? {};
  const form = useZodForm(sendSchema, {
    defaultValues: {
      note: '', department: c.department ?? '', country: c.country ?? '', counterparty: c.counterparty ?? '',
      contractValue: c.contractValue != null ? String(c.contractValue) : '', neededBy: c.neededBy ?? '',
    },
  });
  const submit = async (v: z.output<typeof sendSchema>) => {
    try {
      const r = await api.post<AskLegalQuestionDTO>(`/ask-legal/questions/${q.id}/send`, { note: v.note, context: contextPayload(v) });
      onSent(r);
      await qc.invalidateQueries({ queryKey: ['ask-legal', 'mine'] });
      toast.success(t('sentTitle', { ref: r.request?.reference ?? '' }));
    } catch (e) {
      form.setError('root', { message: errText(e, t('sendFailed')) });
    }
  };
  if (!open) {
    return (
      <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-fg-muted">{t('stillNeed')}</p>
        <Button variant="secondary" onClick={() => setOpen(true)}><Send className="h-4 w-4" aria-hidden />{t('sendToLegal')}</Button>
      </div>
    );
  }
  return (
    <div className="border-t border-border pt-4">
      <h3 className="font-display text-base">{t('sendTitle')}</h3>
      <p className="mb-3 mt-1 text-sm text-fg-muted">{t('sendHint')}</p>
      <Form form={form} onSubmit={submit} className="space-y-3">
        <FormField form={form} name="note" label={t('noteLabel')}>{(f) => <Textarea rows={3} maxLength={4000} placeholder={t('notePh')} {...f} />}</FormField>
        <ContextFields form={form} />
        <FormRootError form={form} />
        <SubmitButton form={form} className="w-full sm:w-auto"><Send className="h-4 w-4" aria-hidden />{t('sendToLegal')}</SubmitButton>
      </Form>
    </div>
  );
}

function Feedback({ q, onChange }: { q: AskLegalQuestionDTO; onChange: (q: AskLegalQuestionDTO) => void }) {
  const t = useTranslations('askLegal.app');
  const [comment, setComment] = useState('');
  const [pending, setPending] = useState<boolean | null>(null);
  const send = async (helpful: boolean) => {
    try {
      onChange(await api.post<AskLegalQuestionDTO>(`/ask-legal/questions/${q.id}/feedback`, { helpful, comment }));
      toast.success(t('thanks'));
      setPending(null);
    } catch (e) {
      toast.error(errText(e, t('feedbackFailed')));
    }
  };
  if (q.feedback) return <p className="text-xs text-fg-muted">{q.feedback.helpful ? t('ratedHelpful') : t('ratedNotHelpful')}</p>;
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-fg-muted">{t('helpful')}</span>
        <Button size="sm" variant="ghost" aria-pressed={pending === true} onClick={() => void send(true)}><ThumbsUp className="h-4 w-4" aria-hidden />{t('yes')}</Button>
        <Button size="sm" variant="ghost" aria-pressed={pending === false} onClick={() => setPending(false)}><ThumbsDown className="h-4 w-4" aria-hidden />{t('no')}</Button>
      </div>
      {pending === false && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input aria-label={t('whatMissing')} placeholder={t('whatMissing')} value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} />
          <Button size="sm" onClick={() => void send(false)}>{t('sendFeedback')}</Button>
        </div>
      )}
    </div>
  );
}

function SourceDialog({ fileId, title, quote, onClose }: { fileId: string; title: string; quote: string; onClose: () => void }) {
  const t = useTranslations('askLegal.app');
  const src = useQuery<AskLegalSourceTextDTO, ApiError>({ queryKey: ['ask-legal', 'source', fileId], queryFn: () => api.get(`/ask-legal/sources/${fileId}`), retry: false });
  const text = src.data?.text ?? '';
  const at = quote ? text.indexOf(quote.replace(/…$/, '')) : -1;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={title} description={src.data ? src.data.projectName : undefined} className="max-w-2xl">
        {src.isLoading ? <Skeleton className="h-48 w-full" /> : src.isError ? <ErrorState compact title={t('sourceFailed')} /> : (
          <div className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-sunken p-3 text-sm leading-relaxed">
            {at >= 0 ? (<>{text.slice(0, at)}<mark className="rounded bg-accent-soft px-0.5">{text.slice(at, at + quote.length)}</mark>{text.slice(at + quote.length)}</>) : text}
            {src.data?.truncated && <p className="mt-2 text-xs text-fg-subtle">{t('truncated')}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ───────────── Request an NDA ─────────────

const ndaSchema = z.object({
  counterparty: z.string().trim().min(2).max(200),
  counterpartyAddress: z.string().trim().max(400),
  purpose: z.string().trim().min(5).max(1000),
  mutual: z.boolean(),
  termYears: z.string(),
  governingLaw: z.string().min(1),
  otherLaw: z.string().trim().max(80),
  effectiveDate: z.string(),
  changes: z.string().trim().max(2000),
}).superRefine((v, ctx) => {
  if (v.governingLaw === '__other' && v.otherLaw.length < 2) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['otherLaw'], message: 'validation.required' });
});

function NdaPanel({ portal, onOpenMine }: { portal: AskLegalPortalDTO; onOpenMine: () => void }) {
  const t = useTranslations('askLegal.app');
  const qc = useQueryClient();
  const nda = portal.nda!;
  const form = useZodForm(ndaSchema, {
    defaultValues: {
      counterparty: '', counterpartyAddress: '', purpose: '', mutual: true, termYears: String(nda.standardTermYears),
      governingLaw: nda.allowedGoverningLaws[0] ?? '__other', otherLaw: '', effectiveDate: '', changes: '',
    },
  });
  const [result, setResult] = useState<AskLegalQuestionDTO | null>(null);
  const law = form.watch('governingLaw');
  const submit = async (v: z.output<typeof ndaSchema>) => {
    try {
      const r = await api.post<AskLegalQuestionDTO>('/ask-legal/nda', {
        counterparty: v.counterparty, counterpartyAddress: v.counterpartyAddress, purpose: v.purpose, mutual: v.mutual,
        termYears: Number(v.termYears), governingLaw: v.governingLaw === '__other' ? v.otherLaw : v.governingLaw,
        ...(v.effectiveDate ? { effectiveDate: v.effectiveDate } : {}), changes: v.changes,
      });
      setResult(r);
      await qc.invalidateQueries({ queryKey: ['ask-legal', 'mine'] });
    } catch (e) {
      form.setError('root', { message: errText(e, t('ndaFailed')) });
    }
  };
  if (result) {
    return (
      <Card className="space-y-4 p-4 sm:p-5" aria-live="polite">
        {result.documentPath ? (
          <>
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-positive" aria-hidden />
              <div><h2 className="font-display text-xl">{t('ndaReadyTitle')}</h2><p className="mt-1 text-sm text-fg-muted">{t('ndaReadyBody')}</p></div>
            </div>
            <a href={api.url(result.documentPath)} className={buttonVariants({ size: 'lg', className: 'w-full sm:w-auto' })}><Download className="h-4 w-4" aria-hidden />{t('downloadNda')}</a>
          </>
        ) : (
          <>
            <Notice tone="info" title={t('ndaRoutedTitle')}>
              <ul className="mt-1 list-disc pl-5">{result.issues.map((i) => <li key={i}>{t(`ndaIssue.${i}`)}</li>)}</ul>
            </Notice>
            {result.request && <SentNotice q={result} onOpenMine={onOpenMine} />}
          </>
        )}
        <Button variant="ghost" onClick={() => { setResult(null); form.reset(); }}>{t('anotherNda')}</Button>
      </Card>
    );
  }
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-4 flex items-start gap-3">
        <FileSignature className="mt-0.5 h-5 w-5 shrink-0 text-fg-muted" aria-hidden />
        <p className="text-sm text-fg-muted">{t('ndaIntro', { years: nda.standardTermYears })}</p>
      </div>
      <Form form={form} onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <FormField form={form} name="counterparty" label={t('ndaCounterparty')} required>{(f) => <Input maxLength={200} autoComplete="organization" {...f} />}</FormField>
        <FormField form={form} name="counterpartyAddress" label={t('ndaAddress')}>{(f) => <Input maxLength={400} {...f} />}</FormField>
        <FormField form={form} name="purpose" label={t('ndaPurpose')} required className="sm:col-span-2">{(f) => <Textarea rows={2} maxLength={1000} placeholder={t('ndaPurposePh')} {...f} />}</FormField>
        <FormField form={form} name="governingLaw" label={t('ndaLaw')} required>
          {(f) => (
            <Select {...f}>
              {nda.allowedGoverningLaws.map((l) => <option key={l} value={l}>{l}</option>)}
              <option value="__other">{t('ndaOtherLaw')}</option>
            </Select>
          )}
        </FormField>
        {law === '__other'
          ? <FormField form={form} name="otherLaw" label={t('ndaOtherLawLabel')} required hint={t('needsApproval')}>{(f) => <Input maxLength={80} {...f} />}</FormField>
          : <FormField form={form} name="termYears" label={t('ndaTerm')}>
            {(f) => <Select {...f}>{Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{t('years', { count: n })}{n > nda.maxTermYears ? ` · ${t('needsApproval')}` : ''}</option>)}</Select>}
          </FormField>}
        {law === '__other' && (
          <FormField form={form} name="termYears" label={t('ndaTerm')}>
            {(f) => <Select {...f}>{Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{t('years', { count: n })}</option>)}</Select>}
          </FormField>
        )}
        <FormField form={form} name="effectiveDate" label={t('ndaDate')}>{(f) => <Input type="date" {...f} />}</FormField>
        <FormField form={form} name="mutual" label={t('ndaMutual')} hint={nda.allowOneWay ? undefined : t('oneWayHint')}
          render={({ value, setValue, id }) => (
            <div className="flex h-9 items-center gap-2"><Switch id={id} checked={value} onCheckedChange={(v) => setValue(v)} /><span className="text-sm">{value ? t('mutualYes') : t('mutualNo')}</span></div>
          )} />
        <FormField form={form} name="changes" label={t('ndaChanges')} hint={t('ndaChangesHint')} className="sm:col-span-2">{(f) => <Textarea rows={2} maxLength={2000} {...f} />}</FormField>
        <FormRootError form={form} className="sm:col-span-2" />
        <div className="sm:col-span-2"><SubmitButton form={form} size="lg" className="w-full sm:w-auto">{t('ndaSubmit')}</SubmitButton></div>
      </Form>
    </Card>
  );
}

// ───────────── Contract review request ─────────────

const reviewSchema = z.object({
  counterparty: z.string().trim().min(2).max(200),
  contractType: z.string().trim().min(2).max(120),
  summary: z.string().trim().min(5).max(4000),
  contractValue: contextShape.contractValue,
  neededBy: z.string(),
  department: z.string().trim().max(120),
});

function ReviewPanel({ onOpenMine }: { onOpenMine: () => void }) {
  const t = useTranslations('askLegal.app');
  const qc = useQueryClient();
  const form = useZodForm(reviewSchema, { defaultValues: { counterparty: '', contractType: '', summary: '', contractValue: '', neededBy: '', department: '' } });
  const [files, setFiles] = useState<File[]>([]);
  const [result, setResult] = useState<AskLegalQuestionDTO | null>(null);
  const submit = async (v: z.output<typeof reviewSchema>) => {
    if (!files.length) { form.setError('root', { message: t('attachContract') }); return; }
    try {
      const r = await api.upload<AskLegalQuestionDTO>('/ask-legal/contract-review', files, {
        counterparty: v.counterparty, contractType: v.contractType, summary: v.summary, neededBy: v.neededBy, department: v.department,
        ...(v.contractValue ? { contractValue: String(Number(v.contractValue.replace(',', '.'))) } : {}),
      });
      setResult(r);
      await qc.invalidateQueries({ queryKey: ['ask-legal', 'mine'] });
    } catch (e) {
      form.setError('root', { message: errText(e, t('reviewFailed')) });
    }
  };
  if (result) {
    return (
      <Card className="space-y-3 p-4 sm:p-5">
        <SentNotice q={result} onOpenMine={onOpenMine} />
        <Button variant="ghost" onClick={() => { setResult(null); setFiles([]); form.reset(); }}>{t('anotherReview')}</Button>
      </Card>
    );
  }
  return (
    <Card className="p-4 sm:p-5">
      <p className="mb-4 text-sm text-fg-muted">{t('reviewIntro')}</p>
      <Form form={form} onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <FormField form={form} name="counterparty" label={t('ctxCounterparty')} required>{(f) => <Input maxLength={200} {...f} />}</FormField>
        <FormField form={form} name="contractType" label={t('contractType')} required>{(f) => <Input maxLength={120} placeholder={t('contractTypePh')} {...f} />}</FormField>
        <FormField form={form} name="summary" label={t('keyFacts')} required hint={t('keyFactsHint')} className="sm:col-span-2">{(f) => <Textarea rows={3} maxLength={4000} {...f} />}</FormField>
        <FormField form={form} name="contractValue" label={t('ctxValue')}>{(f) => <Input inputMode="decimal" maxLength={16} {...f} />}</FormField>
        <FormField form={form} name="neededBy" label={t('ctxNeededBy')}>{(f) => <Input type="date" min={new Date().toISOString().slice(0, 10)} {...f} />}</FormField>
        <FormField form={form} name="department" label={t('ctxDepartment')}>{(f) => <Input maxLength={120} {...f} />}</FormField>
        <div className="sm:col-span-2">
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-dashed border-border-strong px-3 py-2 text-ui text-fg-muted hover:bg-surface-2 focus-within:ring-2 focus-within:ring-[var(--ring)]">
            <Paperclip className="h-4 w-4" aria-hidden /><span>{t('attachFiles')}</span>
            <input type="file" multiple className="sr-only" onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, 10)); e.target.value = ''; }} />
          </label>
          {files.length > 0 && (
            <ul className="mt-2 space-y-1">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm">
                  <span className="truncate"><FileText className="mr-1 inline h-3.5 w-3.5" aria-hidden />{f.name} <span className="text-fg-subtle">({formatBytes(f.size)})</span></span>
                  <button type="button" aria-label={t('removeFile', { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-1 text-fg-muted hover:text-fg"><X className="h-3.5 w-3.5" aria-hidden /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <FormRootError form={form} className="sm:col-span-2" />
        <div className="sm:col-span-2"><SubmitButton form={form} size="lg" className="w-full sm:w-auto">{t('reviewSubmit')}</SubmitButton></div>
      </Form>
    </Card>
  );
}

// ───────────── My requests ─────────────

function MinePanel({ portal }: { portal: AskLegalPortalDTO }) {
  const t = useTranslations('askLegal.app');
  const list = useQuery<AskLegalQuestionDTO[], ApiError>({ queryKey: ['ask-legal', 'mine'], queryFn: () => api.get('/ask-legal/questions'), refetchInterval: 30_000 });
  const [open, setOpen] = useState<string | null>(null);
  if (list.isLoading) return <div className="space-y-2"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>;
  if (list.isError) return <ErrorState title={t('loadFailed')} onRetry={() => void list.refetch()} />;
  if (!list.data?.length) return <EmptyState icon={<Inbox />} title={t('mineEmpty')} description={t('mineEmptyDesc')} />;
  return (
    <ul className="space-y-2">
      {list.data.map((q) => (
        <li key={q.id}>
          <Card className="overflow-hidden">
            <button type="button" aria-expanded={open === q.id} onClick={() => setOpen(open === q.id ? null : q.id)} className="flex w-full items-start gap-3 p-4 text-left hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]">
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm font-medium">{q.question}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                  <StatusBadge q={q} />
                  {q.request && <span className="font-mono">{q.request.reference} · {t(`reqStatus.${q.request.status}`)}</span>}
                  <span>{new Date(q.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                </div>
              </div>
              <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-fg-subtle transition-transform ${open === q.id ? 'rotate-180' : ''}`} aria-hidden />
            </button>
            {open === q.id && (
              <div className="space-y-3 border-t border-border p-4">
                {q.request ? <RequestThread q={q} /> : q.status === 'answered' && q.answer ? <AnswerText text={q.answer} /> : null}
                {q.documentPath && <a href={api.url(q.documentPath)} className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Download className="h-4 w-4" aria-hidden />{t('downloadNda')}</a>}
                {!q.request && q.canSendToLegal && q.status !== 'answered' && <SendToLegal q={q} answered={false} onSent={() => void list.refetch()} />}
              </div>
            )}
          </Card>
        </li>
      ))}
      <li className="pt-2 text-center text-xs text-fg-subtle">{portal.portalPath ? <Link href={portal.portalPath} className="hover:underline">{t('usePortal')} <ArrowRight className="inline h-3 w-3" aria-hidden /></Link> : null}</li>
    </ul>
  );
}

function RequestThread({ q }: { q: AskLegalQuestionDTO }) {
  const t = useTranslations('askLegal.app');
  const id = q.request!.id;
  const req = useQuery<PublicIntakeRequestDTO & { id: string }, ApiError>({ queryKey: ['ask-legal', 'request', id], queryFn: () => api.get(`/ask-legal/requests/${id}`) });
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const reply = async () => {
    setSending(true);
    try {
      await api.post<IntakeMessageDTO>(`/ask-legal/requests/${id}/messages`, { body });
      setBody('');
      await req.refetch();
    } catch (e) {
      toast.error(errText(e, t('replyFailed')));
    } finally {
      setSending(false);
    }
  };
  if (req.isLoading) return <Skeleton className="h-20 w-full" />;
  if (req.isError || !req.data) return <ErrorState compact title={t('loadFailed')} />;
  const r = req.data;
  return (
    <div className="space-y-3">
      {r.resolution && (
        <div className="rounded-md border border-positive/30 bg-positive-soft p-3">
          <p className="text-xs font-medium text-positive">{t('legalAnswer')}</p>
          <p className="mt-1 whitespace-pre-wrap text-sm">{r.resolution}</p>
        </div>
      )}
      {r.messages.length > 0 && (
        <ul className="space-y-2">
          {r.messages.map((m) => (
            <li key={m.id} className={`rounded-md px-3 py-2 text-sm ${m.fromRequester ? 'ml-6 bg-accent-soft/50' : 'mr-6 bg-surface-2'}`}>
              <p className="text-2xs text-fg-subtle">{m.fromRequester ? t('you') : m.authorName} · {new Date(m.createdAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
              <p className="mt-0.5 whitespace-pre-wrap">{m.body}</p>
            </li>
          ))}
        </ul>
      )}
      {r.canReply && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Textarea aria-label={t('replyLabel')} rows={2} placeholder={t('replyPh')} value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
          <Button className="sm:self-end" loading={sending} disabled={!body.trim()} onClick={() => void reply()}><Send className="h-4 w-4" aria-hidden />{t('reply')}</Button>
        </div>
      )}
      {!r.canReply && !r.resolution && <Badge tone="neutral">{t(`reqStatus.${r.status}`)}</Badge>}
      {r.attachments.length > 0 && <p className="text-xs text-fg-subtle"><CircleAlert className="mr-1 inline h-3 w-3" aria-hidden />{t('attachments', { count: r.attachments.length })}</p>}
    </div>
  );
}
