'use client';
// Phase 13 — V: thumbs up / down on an AI output, with optional reasons and a comment for a thumbs down.
// The caller's ratings for a whole container (thread, grid, contract, research run, agent run) load in one request
// that every button in it shares; a rating updates that cache in place.
import { useState } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FEEDBACK_REASONS, type FeedbackReason, type FeedbackResourceType, type MyFeedbackDTO } from '@edura/shared';
import { Button, Checkbox, Popover, PopoverContent, PopoverTrigger, Textarea, Tooltip } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

export const myFeedbackKey = (resourceType: FeedbackResourceType, scopeId: string) => ['feedback', 'mine', resourceType, scopeId] as const;

const downSchema = z.object({
  reasons: z.array(z.enum(FEEDBACK_REASONS)).max(FEEDBACK_REASONS.length),
  comment: z.string().trim().max(2000),
});

const btn = 'inline-flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-fg-subtle transition-colors duration-150 hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50';

export function FeedbackButtons({ resourceType, resourceId, scopeId, className }: {
  resourceType: FeedbackResourceType; resourceId: string; scopeId: string; className?: string;
}) {
  const t = useTranslations('valueP13.feedback');
  const qc = useQueryClient();
  const key = myFeedbackKey(resourceType, scopeId);
  const mine = useQuery({
    queryKey: key,
    queryFn: () => api.get<MyFeedbackDTO[]>(`/feedback/mine?resourceType=${resourceType}&scopeId=${encodeURIComponent(scopeId)}`),
    staleTime: 5 * 60_000,
  });
  const current = mine.data?.find((f) => f.resourceId === resourceId) ?? null;
  const [open, setOpen] = useState(false);

  const replace = (next: MyFeedbackDTO | null) =>
    qc.setQueryData<MyFeedbackDTO[]>(key, (old) => [...(old ?? []).filter((f) => f.resourceId !== resourceId), ...(next ? [next] : [])]);

  const submit = useMutation({
    mutationFn: (v: { rating: 'up' | 'down'; reasons?: FeedbackReason[]; comment?: string }) =>
      api.put<MyFeedbackDTO>('/feedback', { resourceType, resourceId, rating: v.rating, reasons: v.reasons ?? [], comment: v.comment ?? '' }),
    onSuccess: (row) => { replace(row); toast.success(t('thanks')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const clear = useMutation({
    mutationFn: () => api.del(`/feedback/${resourceType}/${resourceId}`),
    onSuccess: () => replace(null),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const busy = submit.isPending || clear.isPending;

  const form = useZodForm(downSchema, { defaultValues: { reasons: [], comment: '' } });
  const onOpenChange = (o: boolean) => {
    if (o) form.reset({ reasons: current?.rating === 'down' ? current.reasons : [], comment: current?.rating === 'down' ? current.comment : '' });
    setOpen(o);
  };

  return (
    <div className={cn('inline-flex items-center gap-0.5', className)} role="group" aria-label={t('groupLabel')}>
      <Tooltip content={current?.rating === 'up' ? t('removeRating') : t('helpful')}>
        <button
          type="button" className={cn(btn, current?.rating === 'up' && 'text-positive')} aria-pressed={current?.rating === 'up'}
          aria-label={t('helpful')} disabled={busy}
          onClick={() => (current?.rating === 'up' ? clear.mutate() : submit.mutate({ rating: 'up' }))}
        >
          <ThumbsUp className="h-3.5 w-3.5" fill={current?.rating === 'up' ? 'currentColor' : 'none'} />
        </button>
      </Tooltip>
      <Popover open={open} onOpenChange={onOpenChange}>
        <Tooltip content={t('notHelpful')}>
          <PopoverTrigger asChild>
            <button type="button" className={cn(btn, current?.rating === 'down' && 'text-negative')} aria-pressed={current?.rating === 'down'} aria-label={t('notHelpful')} disabled={busy}>
              <ThumbsDown className="h-3.5 w-3.5" fill={current?.rating === 'down' ? 'currentColor' : 'none'} />
            </button>
          </PopoverTrigger>
        </Tooltip>
        <PopoverContent className="w-[min(20rem,calc(100vw-2rem))] p-3" align="start">
          <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => submit.mutate({ rating: 'down', ...v }, { onSuccess: () => setOpen(false) })}>
            <div>
              <h3 className="text-sm font-medium">{t('whatWrong')}</h3>
              <p className="mt-0.5 text-xs text-fg-subtle">{t('whatWrongHint')}</p>
            </div>
            <FormField form={form} name="reasons" label={t('reasonsLabel')} render={({ value, setValue }) => (
              <div className="flex flex-col gap-1.5">
                {FEEDBACK_REASONS.map((r) => {
                  const checked = (value ?? []).includes(r);
                  return (
                    <label key={r} className="flex cursor-pointer items-center gap-2 text-ui">
                      <Checkbox checked={checked} onCheckedChange={(c) => setValue(c ? [...(value ?? []), r] : (value ?? []).filter((x) => x !== r))} />
                      {t(`reasons.${r}`)}
                    </label>
                  );
                })}
              </div>
            )} />
            <FormField form={form} name="comment" label={t('commentLabel')} hint={t('commentHint')}>
              {(f) => <Textarea rows={3} maxLength={2000} placeholder={t('commentPlaceholder')} {...f} />}
            </FormField>
            <FormRootError form={form} />
            <div className="flex items-center justify-between gap-2">
              {current?.rating === 'down'
                ? <Button type="button" variant="ghost" size="sm" onClick={() => clear.mutate(undefined, { onSuccess: () => setOpen(false) })}>{t('removeRating')}</Button>
                : <span />}
              <SubmitButton form={form} size="sm" loading={submit.isPending}>{t('send')}</SubmitButton>
            </div>
          </Form>
        </PopoverContent>
      </Popover>
    </div>
  );
}
