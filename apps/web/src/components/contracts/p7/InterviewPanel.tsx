'use client';
// Phase 8 - H1: guided-interview mode of the playbook builder. The assistant asks structured questions about positions that
// were never written down; the answers become rules that cite the answer they came from.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { MessagesSquare } from 'lucide-react';
import { toast } from 'sonner';
import type { InterviewDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from '@/components/contracts/shared';

export function InterviewPanel({ sessionId, onConverted }: { sessionId: string; onConverted: () => void }) {
  const t = useTranslations('playbookP8');
  const qc = useQueryClient();
  const base = `/playbook-builder/sessions/${sessionId}/interview`;
  const key = ['playbook-builder', sessionId, 'interview'] as const;
  const [open, setOpen] = useState(false);
  const [topics, setTopics] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ interview: InterviewDTO | null }>(base) });
  const interview = q.data?.interview && q.data.interview.status === 'open' ? q.data.interview : null;

  useEffect(() => {
    if (interview) setAnswers(Object.fromEntries(interview.answers.map((a) => [a.questionId, a.answer])));
  }, [interview?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useMutation({
    mutationFn: () => api.post<InterviewDTO>(`${base}/start`, { topics: topics.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 20) }),
    onSuccess: (d) => { qc.setQueryData(key, { interview: d }); setTopics(''); setOpen(true); },
    onError: (e) => toast.error(errText(e, t('startFailed'))),
  });
  const saveAnswers = useMutation({
    mutationFn: () => api.post<InterviewDTO>(`${base}/answers`, { answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })) }),
    onSuccess: (d) => qc.setQueryData(key, { interview: d }),
    onError: (e) => toast.error(errText(e)),
  });
  const convert = useMutation({
    mutationFn: async () => { await saveAnswers.mutateAsync(); return api.post<{ added: string[]; replaced: string[] }>(`${base}/convert`); },
    onSuccess: (r) => {
      toast.success(t('converted', { added: r.added.length, replaced: r.replaced.length }));
      void qc.invalidateQueries({ queryKey: key });
      setOpen(false);
      onConverted();
    },
    onError: (e) => toast.error(errText(e, t('convertFailed'))),
  });

  const answered = Object.values(answers).filter((a) => a.trim()).length;

  return (
    <section>
      <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{t('title')}</h2>
      <p className="mb-2 text-xs text-fg-muted">{t('hint')}</p>
      {interview ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}><MessagesSquare className="h-3.5 w-3.5" />{t('continue')}</Button>
          <Badge>{t('progress', { done: interview.answers.length, total: interview.questions.length })}</Badge>
        </div>
      ) : (
        <div className="space-y-2">
          <Input aria-label={t('topics')} placeholder={t('topicsPlaceholder')} value={topics} onChange={(e) => setTopics(e.target.value)} className="h-8 text-xs" />
          <Button variant="secondary" size="sm" loading={start.isPending} onClick={() => start.mutate()}><MessagesSquare className="h-3.5 w-3.5" />{t('start')}</Button>
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('dialogTitle')} description={t('dialogHint')} className="max-w-[720px]">
          {!interview && <Skeleton className="h-40 w-full" />}
          <div className="max-h-[60vh] space-y-4 overflow-auto pr-1">
            {interview?.questions.map((qq, i) => (
              <Field key={qq.id} label={`${i + 1}. ${qq.topic}`} htmlFor={`iv-${qq.id}`} hint={qq.hint ? t('example', { hint: qq.hint }) : undefined}>
                <p className="mb-1 text-[13px] text-fg-muted">{qq.question}</p>
                <Textarea id={`iv-${qq.id}`} rows={3} value={answers[qq.id] ?? ''} maxLength={3000} onChange={(e) => setAnswers((a) => ({ ...a, [qq.id]: e.target.value }))} />
              </Field>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-fg-muted">{t('answered', { n: answered })}</span>
            <Button variant="ghost" onClick={() => saveAnswers.mutate()} loading={saveAnswers.isPending} disabled={!interview}>{t('saveProgress')}</Button>
            <Button onClick={() => convert.mutate()} loading={convert.isPending} disabled={!answered}>{t('convert')}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
