'use client';
// Phase 7 — D5: the playbook builder conversation. Sources on the left, the chat in the middle, the draft rules
// (each citing its source clauses) and the test run on a sample contract on the right; save as a playbook.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { FileText, FileUp, FlaskConical, MessagesSquare, Save, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  PLAYBOOK_SEVERITIES,
  type BuilderRule, type BuilderSessionDTO, type PlaybookDetailP7DTO, type PlaybookSeverity,
} from '@edura/shared';
import { Badge, Breadcrumbs, Button, buttonVariants, Dialog, DialogContent, DialogFooter, EmptyState, Input, OverflowActions, Select, Skeleton, Spinner, StatusDot, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { errText, LabelChip, SeverityTag } from '@/components/contracts/shared';
import { MatchedBadge } from '@/components/contracts/p7/FollowUpPanel';
import { AbsenceSwitch, FallbackList, SourceQuotes, UnacceptableList } from '@/components/contracts/p7/RuleLadderEditor';
import { RedlineDiff } from '@/components/contracts/RedlineDiff';
import { InterviewPanel } from '@/components/contracts/p7/InterviewPanel'; // Phase 8 - H
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { confirmAsync } from '@/components/common/confirm';

const ACCEPT = '.pdf,.docx,.doc,.txt,.md,.rtf,.html';

export default function PlaybookBuilderPage() {
  const t = useTranslations('playbookP7');
  const { sessionId } = useParams<{ sessionId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const key = ['playbook-builder', sessionId] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.get<BuilderSessionDTO>(`/playbook-builder/sessions/${sessionId}`) });
  const s = q.data;
  const put = (d: BuilderSessionDTO) => { qc.setQueryData(key, d); void qc.invalidateQueries({ queryKey: ['playbook-builder'], exact: true }); };

  const srcRef = useRef<HTMLInputElement>(null);
  const testRef = useRef<HTMLInputElement>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);

  useEffect(() => { chatEnd.current?.scrollIntoView({ block: 'end' }); }, [s?.messages.length]);

  const addSources = useMutation({
    mutationFn: (files: File[]) => api.upload<BuilderSessionDTO>(`/playbook-builder/sessions/${sessionId}/sources`, files),
    onSuccess: put, onError: (e) => toast.error(errText(e, t('builder.sourceFailed'))),
  });
  const removeSource = useMutation({
    mutationFn: (id: string) => api.del<BuilderSessionDTO>(`/playbook-builder/sessions/${sessionId}/sources/${id}`),
    onSuccess: put, onError: (e) => toast.error(errText(e)),
  });
  const send = useMutation({
    mutationFn: (content: string) => api.post<BuilderSessionDTO>(`/playbook-builder/sessions/${sessionId}/messages`, { content }),
    onSuccess: (d) => { put(d); setMessage(''); },
    onError: (e) => toast.error(errText(e, t('builder.sendFailed'))),
  });
  const patch = useMutation({
    mutationFn: (body: Partial<{ name: string; contractType: string; partySide: string; rules: BuilderRule[] }>) => api.patch<BuilderSessionDTO>(`/playbook-builder/sessions/${sessionId}`, body),
    onSuccess: put, onError: (e) => toast.error(errText(e)),
  });
  const test = useMutation({
    mutationFn: (file: File) => api.upload<BuilderSessionDTO>(`/playbook-builder/sessions/${sessionId}/test`, [file]),
    onSuccess: (d) => { put(d); toast.success(t('builder.tested')); },
    onError: (e) => toast.error(errText(e, t('builder.testFailed'))),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/playbook-builder/sessions/${sessionId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['playbook-builder'] }); router.push('/contracts/playbooks/builder'); },
  });

  if (q.isLoading) return <div className="space-y-3 px-4 pt-8 sm:px-8"><Skeleton className="h-4 w-40" /><Skeleton className="h-8 w-72" /><Skeleton className="!mt-8 h-[60vh] w-full" /></div>;
  if (q.isError || !s) return <EmptyState icon={<MessagesSquare />} title={t('builder.notFound')} action={<Link href="/contracts/playbooks/builder" className={buttonVariants({ variant: 'secondary' })}>{t('builder.title')}</Link>} />;

  const updateRule = (k: string, p: Partial<BuilderRule>) => patch.mutate({ rules: s.draft.map((r) => (r.key === k ? { ...r, ...p } : r)) });
  const testByKey = new Map((s.test?.results ?? []).map((r) => [r.ruleKey, r]));

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="border-b border-border px-4 pb-4 pt-6 sm:px-8">
        <Breadcrumbs className="mb-2" items={[{ label: t('common.playbooks'), href: '/contracts/playbooks' }, { label: t('builder.title'), href: '/contracts/playbooks/builder' }, { label: s.name }]} />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
          <div className="min-w-0 flex-1">
            <Input aria-label={t('builder.name')} defaultValue={s.name} key={s.name} onBlur={(e) => { if (e.target.value.trim() && e.target.value !== s.name) patch.mutate({ name: e.target.value.trim() }); }}
              className="-ml-2 h-10 w-full max-w-md border-transparent bg-transparent px-2 font-display text-2xl shadow-none hover:border-border focus:border-border-strong focus:bg-surface" />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input aria-label={t('builder.contractType')} placeholder={t('builder.contractType')} defaultValue={s.contractType} key={`t${s.contractType}`} className="h-7 w-36 text-xs" onBlur={(e) => { if (e.target.value !== s.contractType) patch.mutate({ contractType: e.target.value }); }} />
              <Input aria-label={t('builder.partySide')} placeholder={t('builder.partySide')} defaultValue={s.partySide} key={`p${s.partySide}`} className="h-7 w-36 text-xs" onBlur={(e) => { if (e.target.value !== s.partySide) patch.mutate({ partySide: e.target.value }); }} />
              {s.status === 'saved' && s.playbookId && (
                <Link href={`/contracts/playbooks/${s.playbookId}`} className="rounded hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <StatusDot tone="positive" label={t('builder.savedAs')} className="text-xs" />
                </Link>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button onClick={() => setSaveOpen(true)} disabled={!s.draft.length}><Save className="h-4 w-4" />{s.playbookId ? t('builder.saveAgain') : t('builder.save')}</Button>
            <OverflowActions actions={[
              { id: 'delete', label: t('builder.delete'), icon: <Trash2 />, danger: true, onSelect: () => { void confirmAsync(t('builder.confirmDelete')).then((ok) => { if (ok) remove.mutate(); }); } },
            ]} />
          </div>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[260px_1fr_1.1fr]">
        {/* Sources and test */}
        <aside className="space-y-6 overflow-auto border-b border-border bg-surface-raised px-4 py-5 lg:border-b-0 lg:border-r">
          <section>
            <h2 className="eyebrow mb-1.5">{t('builder.sources')}</h2>
            <p className="mb-3 text-xs leading-relaxed text-fg-muted">{t('builder.sourcesHint')}</p>
            <ul className="mb-3 space-y-1">
              {s.sources.map((x) => (
                <li key={x.id} className="flex items-center gap-2 rounded-md border border-border bg-surface py-1 pl-2.5 pr-1 text-xs shadow-card">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
                  <span className="min-w-0 flex-1 truncate" title={x.fileName}>{x.fileName}</span>
                  <Button variant="ghost" size="icon-sm" aria-label={t('builder.removeSource')} onClick={() => removeSource.mutate(x.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                </li>
              ))}
            </ul>
            <Button variant="secondary" size="sm" loading={addSources.isPending} onClick={() => srcRef.current?.click()}><FileUp className="h-3.5 w-3.5" />{t('builder.upload')}</Button>
            <input ref={srcRef} type="file" multiple className="hidden" accept={ACCEPT} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) addSources.mutate(f); }} />
          </section>
          <section>
            <h2 className="eyebrow mb-1.5">{t('builder.test')}</h2>
            <p className="mb-3 text-xs leading-relaxed text-fg-muted">{t('builder.testHint')}</p>
            <Button variant="secondary" size="sm" disabled={!s.draft.length} loading={test.isPending} onClick={() => testRef.current?.click()}><FlaskConical className="h-3.5 w-3.5" />{t('builder.runTest')}</Button>
            <input ref={testRef} type="file" className="hidden" accept={ACCEPT} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) test.mutate(f); }} />
            {s.test && <p className="mt-2 text-xs text-fg-muted">{t('builder.testedOn', { file: s.test.fileName })}</p>}
          </section>
          {/* Phase 8 - H: guided interview about unwritten positions */}
          <InterviewPanel sessionId={sessionId} onConverted={() => void qc.invalidateQueries({ queryKey: key })} />
        </aside>

        {/* Chat */}
        <section className="flex min-h-[50vh] flex-col border-b border-border lg:border-b-0 lg:border-r" aria-label={t('builder.chat')}>
          <div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-5 sm:px-5">
            {!s.messages.length && <EmptyState compact icon={<MessagesSquare />} title={t('builder.chat')} description={t('builder.chatEmpty')} />}
            {s.messages.map((m) => (
              <div key={m.id} className={cn('max-w-[85%] rounded-lg px-3.5 py-2.5 text-ui leading-relaxed', m.role === 'user' ? 'ml-auto bg-surface-3 text-fg' : 'border border-border bg-surface text-fg shadow-card')}>
                <p className="whitespace-pre-wrap">{m.content}</p>
                {m.changes.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{m.changes.slice(0, 12).map((c, i) => <Badge key={i} variant="outline">{c}</Badge>)}</div>}
              </div>
            ))}
            {send.isPending && <div className="flex items-center gap-2 text-ui text-fg-muted"><Spinner />{t('builder.thinking')}</div>}
            <div ref={chatEnd} />
          </div>
          <form method="post" className="flex items-end gap-2 border-t border-border bg-surface px-4 py-3" onSubmit={(e) => { e.preventDefault(); if (message.trim()) send.mutate(message.trim()); }}>
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} aria-label={t('builder.message')}
              placeholder={s.draft.length ? t('builder.placeholderEdit') : t('builder.placeholderDraft')} className="min-h-12 flex-1"
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (message.trim()) send.mutate(message.trim()); } }} />
            <Button type="submit" size="icon" className="rounded-full" aria-label={t('builder.send')} loading={send.isPending} disabled={!message.trim()}>{!send.isPending && <Send className="h-4 w-4" />}</Button>
          </form>
        </section>

        {/* Draft */}
        <section className="overflow-auto px-4 py-5 sm:px-5" aria-label={t('builder.draft')}>
          <h2 className="mb-3 font-display text-xl">{t('builder.draft')} <span className="font-sans text-sm tabular-nums text-fg-subtle">{s.draft.length}</span></h2>
          {!s.draft.length && <p className="rounded-lg border border-dashed border-border-strong px-4 py-6 text-center text-ui text-fg-muted">{t('builder.draftEmpty')}</p>}
          <ol className={s.draft.length ? 'divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-card' : 'hidden'}>
            {s.draft.map((r, i) => {
              const res = testByKey.get(r.key);
              const expanded = open === r.key;
              return (
                <li key={r.key} className={expanded ? 'bg-surface-raised' : undefined}>
                  <div className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="w-5 shrink-0 text-xs tabular-nums text-fg-subtle">{i + 1}.</span>
                      <button type="button" className="min-w-0 flex-1 truncate rounded text-left text-sm font-medium text-fg hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" onClick={() => setOpen(expanded ? null : r.key)} aria-expanded={expanded}>{r.title}</button>
                      {r.absenceAcceptable && <Badge variant="outline" className="hidden sm:inline-flex">{t('rules.optional')}</Badge>}
                      <SeverityTag severity={r.severity} />
                      {res && (res.error ? <Badge variant="dot" tone="negative">{t('builder.testError')}</Badge> : <LabelChip label={res.label} />)}
                      <Button variant="ghost" size="icon-sm" aria-label={t('rules.remove')} onClick={() => patch.mutate({ rules: s.draft.filter((x) => x.key !== r.key) })}><Trash2 className="h-3.5 w-3.5" /></Button>
                    </div>
                    {!expanded && <p className="ml-7 mt-0.5 line-clamp-2 text-xs leading-relaxed text-fg-muted">{r.standardPosition}</p>}
                    {expanded && <RuleEditor rule={r} onSave={(p) => updateRule(r.key, p)} />}
                    {expanded && res && (
                      <div className="mt-3 space-y-2.5 rounded-md border border-border bg-surface px-3 py-3 text-xs sm:ml-7">
                        <div className="flex items-center gap-3"><span className="eyebrow">{t('builder.testResult')}</span><MatchedBadge matched={res.matched} /></div>
                        {res.error ? <p className="text-negative">{res.error}</p> : (
                          <>
                            <p className="border-l-2 border-accent/60 pl-3 font-serif text-ui leading-relaxed text-fg">{res.clauseText ?? t('builder.clauseMissing')}</p>
                            <p className="text-fg-muted">{res.explanation}</p>
                            {res.suggestedRedline && <RedlineDiff original={res.clauseText} revised={res.suggestedRedline} />}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      </div>
      {saveOpen && <SaveDialog open={saveOpen} onOpenChange={setSaveOpen} session={s} onSaved={(d) => { put(d.session); toast.success(t('builder.savedToast')); router.push(`/contracts/playbooks/${d.playbook.id}`); }} />}
    </div>
  );
}

const ruleSchema = z.object({
  title: z.string().trim().min(1).max(200),
  severity: z.enum(PLAYBOOK_SEVERITIES),
  standardPosition: z.string().trim().min(1).max(4000),
  guidance: z.string().max(4000),
});

function RuleEditor({ rule, onSave }: { rule: BuilderRule; onSave: (p: Partial<BuilderRule>) => void }) {
  const t = useTranslations('playbookP7');
  const form = useZodForm(ruleSchema, { defaultValues: { title: rule.title, severity: rule.severity, standardPosition: rule.standardPosition, guidance: rule.guidance } });
  // The ladders are edited by their own list components and kept beside the form.
  const [lists, setLists] = useState({ fallbacks: rule.fallbacks, unacceptable: rule.unacceptable, absenceAcceptable: rule.absenceAcceptable });
  useEffect(() => {
    form.reset({ title: rule.title, severity: rule.severity, standardPosition: rule.standardPosition, guidance: rule.guidance });
    setLists({ fallbacks: rule.fallbacks, unacceptable: rule.unacceptable, absenceAcceptable: rule.absenceAcceptable });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule]);
  const listsDirty = JSON.stringify(lists) !== JSON.stringify({ fallbacks: rule.fallbacks, unacceptable: rule.unacceptable, absenceAcceptable: rule.absenceAcceptable });
  return (
    <Form
      form={form} className="mt-3 space-y-3 sm:ml-7"
      onSubmit={(v) => onSave({ ...rule, ...v, ...lists, fallbacks: lists.fallbacks.filter((f) => f.position.trim()), unacceptable: lists.unacceptable.filter((u) => u.deviation.trim()) })}
    >
      <div className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_130px]">
        <FormField form={form} name="title" label={t('rules.title')} required>{(f) => <Input maxLength={200} {...f} />}</FormField>
        <FormField form={form} name="severity" label={t('rules.severity')}>
          {(f) => <Select {...f}>{PLAYBOOK_SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}</Select>}
        </FormField>
      </div>
      <FormField form={form} name="standardPosition" label={t('rules.standard')} required>{(f) => <Textarea className="min-h-16" {...f} />}</FormField>
      <FallbackList idPrefix={`b${rule.key}`} value={lists.fallbacks} onChange={(v) => setLists((l) => ({ ...l, fallbacks: v }))} />
      <UnacceptableList value={lists.unacceptable} onChange={(v) => setLists((l) => ({ ...l, unacceptable: v }))} />
      <AbsenceSwitch value={lists.absenceAcceptable} onChange={(v) => setLists((l) => ({ ...l, absenceAcceptable: v }))} />
      <FormField form={form} name="guidance" label={t('rules.guidance')}>{(f) => <Textarea className="min-h-12" {...f} />}</FormField>
      <SourceQuotes sources={rule.sources} />
      <div className="flex justify-end">
        <SubmitButton form={form} size="sm" disabled={!form.formState.isDirty && !listsDirty}>
          <Save className="h-3.5 w-3.5" />{t('rules.saveRule')}
        </SubmitButton>
      </div>
    </Form>
  );
}

function SaveDialog({ open, onOpenChange, session, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; session: BuilderSessionDTO;
  onSaved: (d: { session: BuilderSessionDTO; playbook: PlaybookDetailP7DTO }) => void;
}) {
  const t = useTranslations('playbookP7');
  const form = useZodForm(z.object({ name: z.string().trim().min(1).max(200), published: z.boolean() }), { defaultValues: { name: session.name, published: false } });
  useEffect(() => { if (open) form.reset({ name: session.name, published: false }); }, [open, session.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: (body: { name: string; published: boolean }) => api.post<{ session: BuilderSessionDTO; playbook: PlaybookDetailP7DTO }>(`/playbook-builder/sessions/${session.id}/save`, body),
    onSuccess: (d) => { onOpenChange(false); onSaved(d); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('builder.saveTitle')} description={session.playbookId ? t('builder.saveAgainHint') : t('builder.saveHint', { n: session.draft.length })}>
        <Form form={form} onSubmit={(v) => m.mutateAsync(v).catch(() => undefined)} className="space-y-4">
          <FormField form={form} name="name" label={t('builder.name')} required>{(f) => <Input autoFocus maxLength={200} {...f} />}</FormField>
          <label className="flex items-center gap-2.5 text-ui text-fg-muted"><Switch checked={form.watch('published')} onCheckedChange={(v) => form.setValue('published', v, { shouldDirty: true })} aria-label={t('builder.publish')} />{t('builder.publish')}</label>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <SubmitButton form={form} loading={m.isPending}><Save className="h-4 w-4" />{t('builder.save')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
