'use client';
// Phase 13 — L1: Intake → Ask Legal insights for the legal team: questions answered vs sent to Legal (deflection), top
// topics, unanswered questions to improve the knowledge base (promote a lawyer's answer to the FAQ), and feedback.
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { BookPlus, Settings2, ThumbsDown, ThumbsUp } from 'lucide-react';
import { toast } from 'sonner';
import type { AskLegalAnalyticsDTO } from '@edura/shared';
import {
  Badge, Button, Card, Dialog, DialogContent, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Table, TableBody, TableCell,
  TableContainer, TableHead, TableHeader, TableRow, Textarea, buttonVariants,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';
import { pct } from './shared';

export function AskLegalAnalytics() {
  const t = useTranslations('askLegal.analytics');
  const tt = useTranslations('askLegal.topics');
  const tg = useTranslations();
  const me = useMe();
  const [days, setDays] = useState('30');
  const [promote, setPromote] = useState<{ id: string; question: string } | null>(null);
  const team = me.data && ['owner', 'admin', 'member'].includes(me.data.role);
  const a = useQuery<AskLegalAnalyticsDTO, ApiError>({
    queryKey: ['ask-legal', 'analytics', days], queryFn: () => api.get(`/ask-legal/admin/analytics?days=${days}`), enabled: !!team,
  });
  if (me.data && !team) return <div className="px-4 py-10 sm:px-8"><EmptyState title={t('teamOnly')} /></div>;
  const d = a.data;
  const tiles = d ? [
    { label: t('questions'), value: String(d.total) },
    { label: t('deflection'), value: pct(d.deflectionRate), hint: t('deflectionHint', { answered: d.answered, total: d.total }) },
    { label: t('sentToLegal'), value: String(d.sentToLegal), hint: t('routedHint', { routed: d.routed, notCovered: d.notCovered }) },
    { label: t('helpful'), value: pct(d.helpfulRate), hint: t('helpfulHint', { up: d.helpful, down: d.notHelpful }) },
  ] : [];
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: tg('intake.detail.intake'), href: '/intake' }]}
        title={t('title')}
        subtitle={t('subtitle')}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label={t('period')} value={days} onChange={(e) => setDays(e.target.value)} className="w-36">
              {['7', '30', '90', '365'].map((x) => <option key={x} value={x}>{t('lastDays', { count: Number(x) })}</option>)}
            </Select>
            {isAdminRole(me.data?.role) && <Link href="/settings?tab=intake#ask-legal" className={buttonVariants({ variant: 'secondary' })}><Settings2 className="h-4 w-4" aria-hidden />{t('configure')}</Link>}
          </div>
        )}
      />
      <div className="flex-1 space-y-6 overflow-y-auto px-4 py-6 md:px-8">
        {a.isError ? <ErrorState title={t('loadFailed')} onRetry={() => void a.refetch()} /> : !d ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {tiles.map((x) => (
                <Card key={x.label} className="p-4">
                  <p className="text-xs text-fg-muted">{x.label}</p>
                  <p className="mt-1 font-display text-3xl tabular-nums">{x.value}</p>
                  {x.hint && <p className="mt-1 text-xs text-fg-subtle">{x.hint}</p>}
                </Card>
              ))}
            </div>
            <p className="text-xs text-fg-subtle">{t('seats', { used: d.requesters.used, cap: d.requesters.cap ?? '∞' })} · {t('templatesLine', { nda: d.byTemplate.nda, review: d.byTemplate.contract_review })}</p>

            <section aria-labelledby="al-topics" className="space-y-2">
              <h2 id="al-topics" className="font-display text-lg">{t('topTopics')}</h2>
              {d.topTopics.length === 0 ? <p className="text-sm text-fg-muted">{t('noData')}</p> : (
                <TableContainer>
                  <Table>
                    <TableHeader><TableRow><TableHead>{t('topic')}</TableHead><TableHead numeric>{t('questions')}</TableHead><TableHead numeric>{t('answered')}</TableHead><TableHead numeric>{t('toLegal')}</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {d.topTopics.map((r) => (
                        <TableRow key={r.topic}>
                          <TableCell>{tt(r.topic)}</TableCell>
                          <TableCell numeric>{r.total}</TableCell>
                          <TableCell numeric>{r.answered}</TableCell>
                          <TableCell numeric>{r.routed}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}
            </section>

            <section aria-labelledby="al-gaps" className="space-y-2">
              <h2 id="al-gaps" className="font-display text-lg">{t('gaps')}</h2>
              <p className="text-xs text-fg-muted">{t('gapsHint')}</p>
              {d.unanswered.length === 0 ? <p className="text-sm text-fg-muted">{t('noGaps')}</p> : (
                <ul className="space-y-2">
                  {d.unanswered.map((u) => (
                    <li key={u.id}>
                      <Card className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="text-sm">{u.question}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                            <Badge tone={u.status === 'routed' ? 'info' : 'caution'}>{t(`gapStatus.${u.status}`)}</Badge>
                            <span>{tt(u.topic)}</span>
                            {u.request && <Link href={`/intake/${u.request.id}`} className="font-mono hover:underline">{u.request.reference}</Link>}
                            {u.promoted && <Badge tone="positive">{t('promoted')}</Badge>}
                          </div>
                        </div>
                        {!u.promoted && (
                          <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setPromote({ id: u.id, question: u.question })}>
                            <BookPlus className="h-3.5 w-3.5" aria-hidden />{t('promote')}
                          </Button>
                        )}
                      </Card>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="al-feedback" className="space-y-2">
              <h2 id="al-feedback" className="font-display text-lg">{t('feedback')}</h2>
              {d.feedback.length === 0 ? <p className="text-sm text-fg-muted">{t('noFeedback')}</p> : (
                <ul className="space-y-2">
                  {d.feedback.map((f) => (
                    <li key={f.id} className="flex items-start gap-2 rounded-md border border-border bg-surface p-3 text-sm">
                      {f.helpful ? <ThumbsUp className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-label={t('wasHelpful')} /> : <ThumbsDown className="mt-0.5 h-4 w-4 shrink-0 text-negative" aria-label={t('notHelpful')} />}
                      <div className="min-w-0"><p className="line-clamp-2">{f.question}</p>{f.comment && <p className="mt-0.5 text-xs text-fg-muted">“{f.comment}”</p>}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
      {promote && <PromoteDialog item={promote} onClose={() => setPromote(null)} />}
    </div>
  );
}

const promoteSchema = z.object({ question: z.string().trim().min(5).max(2000), answer: z.string().trim().min(5).max(20000) });

function PromoteDialog({ item, onClose }: { item: { id: string; question: string }; onClose: () => void }) {
  const t = useTranslations('askLegal.analytics');
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ['ask-legal', 'admin-question', item.id],
    queryFn: () => api.get<{ resolution: string | null; draft: string | null }>(`/ask-legal/admin/questions/${item.id}`),
  });
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent title={t('promoteTitle')} description={t('promoteDesc')} className="max-w-2xl">
        {detail.isLoading ? <Skeleton className="h-40 w-full" /> : (
          <PromoteForm id={item.id} question={item.question} answer={detail.data?.resolution ?? (detail.data?.draft ?? '').replace(/\s?\[\[c:\d+\]\]/g, '')} onDone={async () => { await qc.invalidateQueries({ queryKey: ['ask-legal', 'analytics'] }); onClose(); }} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PromoteForm({ id, question, answer, onDone }: { id: string; question: string; answer: string; onDone: () => Promise<void> }) {
  const t = useTranslations('askLegal.analytics');
  const form = useZodForm(promoteSchema, { defaultValues: { question, answer } });
  const submit = async (v: z.output<typeof promoteSchema>) => {
    try {
      await api.post(`/ask-legal/admin/questions/${id}/promote`, v);
      toast.success(t('promotedToast'));
      await onDone();
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : t('promoteFailed') });
    }
  };
  return (
    <Form form={form} onSubmit={submit} className="space-y-3">
      <FormField form={form} name="question" label={t('faqQuestion')} required>{(f) => <Input maxLength={2000} {...f} />}</FormField>
      <FormField form={form} name="answer" label={t('faqAnswer')} hint={t('faqAnswerHint')} required>{(f) => <Textarea rows={6} maxLength={20000} {...f} />}</FormField>
      <FormRootError form={form} />
      <div className="flex justify-end"><SubmitButton form={form}>{t('promote')}</SubmitButton></div>
    </Form>
  );
}
