'use client';
// Phase 8 - H1: guided-interview mode of the playbook builder. The assistant asks structured questions about positions that
// were never written down; the answers become rules that cite the answer they came from.
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useFieldArray } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { MessagesSquare } from 'lucide-react';
import { toast } from 'sonner';
import type { InterviewDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Input, Skeleton, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errText } from '@/components/contracts/shared';

// Mirrors AnswerInterviewSchema: one answer (up to 3000 characters) per question.
const answersSchema = z.object({
  answers: z.array(z.object({ questionId: z.string().trim().min(1).max(40), answer: z.string().max(3000) })).max(40),
});
type AnswerValues = z.output<typeof answersSchema>;

export function InterviewPanel({ sessionId, onConverted }: { sessionId: string; onConverted: () => void }) {
  const t = useTranslations('playbookP8');
  const qc = useQueryClient();
  const base = `/playbook-builder/sessions/${sessionId}/interview`;
  const key = ['playbook-builder', sessionId, 'interview'] as const;
  const [open, setOpen] = useState(false);
  const [topics, setTopics] = useState('');
  const form = useZodForm(answersSchema, { defaultValues: { answers: [] } });
  const rows = useFieldArray({ control: form.control, name: 'answers' });
  // Questions answered before this visit: sent again even when cleared, so a cleared answer is saved as cleared.
  const stored = useRef<Set<string>>(new Set());

  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ interview: InterviewDTO | null }>(base) });
  const interview = q.data?.interview && q.data.interview.status === 'open' ? q.data.interview : null;

  useEffect(() => {
    if (!interview) return;
    const prior = new Map(interview.answers.map((a) => [a.questionId, a.answer]));
    stored.current = new Set(prior.keys());
    form.reset({ answers: interview.questions.map((qq) => ({ questionId: qq.id, answer: prior.get(qq.id) ?? '' })) });
  }, [interview?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useMutation({
    mutationFn: () => api.post<InterviewDTO>(`${base}/start`, { topics: topics.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 20) }),
    onSuccess: (d) => { qc.setQueryData(key, { interview: d }); setTopics(''); setOpen(true); },
    onError: (e) => toast.error(errText(e, t('startFailed'))),
  });
  const payload = (v: AnswerValues) => ({ answers: v.answers.filter((a) => a.answer || stored.current.has(a.questionId)) });
  const saveAnswers = useMutation({
    mutationFn: (v: AnswerValues) => api.post<InterviewDTO>(`${base}/answers`, payload(v)),
    onSuccess: (d) => qc.setQueryData(key, { interview: d }),
    onError: (e) => toast.error(errText(e)),
  });
  const convert = useMutation({
    mutationFn: async (v: AnswerValues) => { await saveAnswers.mutateAsync(v); return api.post<{ added: string[]; replaced: string[] }>(`${base}/convert`); },
    onSuccess: (r) => {
      toast.success(t('converted', { added: r.added.length, replaced: r.replaced.length }));
      void qc.invalidateQueries({ queryKey: key });
      setOpen(false);
      onConverted();
    },
    onError: (e) => toast.error(errText(e, t('convertFailed'))),
  });

  const answered = (form.watch('answers') ?? []).filter((a) => a.answer.trim()).length;
  const onSave = form.handleSubmit((v) => saveAnswers.mutate(v));
  const onConvert = form.handleSubmit((v) => {
    if (!v.answers.some((a) => a.answer.trim())) { form.setError('root', { message: 'validation.answerAtLeastOne' }); return; }
    convert.mutate(v);
  });

  return (
    <section>
      <h2 className="eyebrow mb-1.5">{t('title')}</h2>
      <p className="mb-3 text-xs leading-relaxed text-fg-muted">{t('hint')}</p>
      {interview ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}><MessagesSquare className="h-3.5 w-3.5" />{t('continue')}</Button>
          <Badge variant="outline">{t('progress', { done: interview.answers.length, total: interview.questions.length })}</Badge>
        </div>
      ) : (
        <div className="space-y-2">
          <Input aria-label={t('topics')} placeholder={t('topicsPlaceholder')} value={topics} onChange={(e) => setTopics(e.target.value)} className="h-7 text-xs" />
          <Button variant="secondary" size="sm" loading={start.isPending} onClick={() => start.mutate()}><MessagesSquare className="h-3.5 w-3.5" />{t('start')}</Button>
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('dialogTitle')} description={t('dialogHint')} className="max-w-[720px]">
          {!interview && <Skeleton className="h-40 w-full" />}
          <Form form={form} onSubmit={(v) => saveAnswers.mutate(v)}>
            <div className="max-h-[60vh] space-y-4 overflow-auto pr-1">
              {interview && rows.fields.map((row, i) => {
                const qq = interview.questions.find((x) => x.id === row.questionId);
                if (!qq) return null;
                return (
                  <FormField
                    key={row.id} form={form} name={`answers.${i}.answer`} label={`${i + 1}. ${qq.topic}`}
                    hint={qq.hint ? t('example', { hint: qq.hint }) : undefined}
                  >
                    {(f) => (
                      <>
                        <p className="text-ui text-fg-muted">{qq.question}</p>
                        <Textarea rows={3} maxLength={3000} {...f} />
                      </>
                    )}
                  </FormField>
                );
              })}
            </div>
            <FormRootError form={form} className="mt-3" />
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <span className="mr-auto text-xs text-fg-muted">{t('answered', { n: answered })}</span>
              <Button type="button" variant="ghost" onClick={() => void onSave()} loading={saveAnswers.isPending && !convert.isPending} disabled={!interview}>{t('saveProgress')}</Button>
              <Button type="button" onClick={() => void onConvert()} loading={convert.isPending} disabled={!interview}>{t('convert')}</Button>
            </div>
          </Form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
