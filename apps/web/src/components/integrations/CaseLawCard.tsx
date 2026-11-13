'use client';
// Phase 14 — P3: Settings → Integrations → Case law. The workspace's own CourtListener token (stored encrypted,
// never shown again), a test button, and where the connection comes from (this workspace, the server, or none).
import { useState } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import { Gavel, PlugZap, Trash2 } from 'lucide-react';
import { SetCaseLawTokenSchema, type CaseLawConnectionDTO, type CaseLawTestResultDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Input, Notice, Skeleton } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { confirmAsync } from '@/components/common/confirm';

const KEY = ['settings', 'case-law'] as const;
const schema = z.object({ token: SetCaseLawTokenSchema.shape.token });

export function CaseLawCard() {
  const t = useTranslations('caseLawP14');
  const fmt = useFormatter();
  const qc = useQueryClient();
  const conn = useQuery({ queryKey: KEY, queryFn: () => api.get<CaseLawConnectionDTO>('/settings/case-law') });
  const [result, setResult] = useState<CaseLawTestResultDTO | null>(null);
  const form = useZodForm(schema, { defaultValues: { token: '' } });

  const test = useMutation({
    mutationFn: () => api.post<CaseLawTestResultDTO>('/settings/case-law/test', {}),
    onSuccess: (r) => { setResult(r); void qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del<CaseLawConnectionDTO>('/settings/case-law'),
    onSuccess: (c) => { qc.setQueryData(KEY, c); setResult(null); toast.success(t('removed')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  async function save(v: z.output<typeof schema>) {
    try {
      const out = await api.put<{ connection: CaseLawConnectionDTO; test: CaseLawTestResultDTO }>('/settings/case-law', { token: v.token });
      qc.setQueryData(KEY, out.connection);
      setResult(out.test);
      form.reset({ token: '' });
      if (out.test.ok) toast.success(t('saved'));
    } catch (err) {
      form.setError('root', { message: errorMessage(err) });
    }
  }

  const d = conn.data;
  const tone = !d?.configured ? 'neutral' : d.origin === 'workspace' && d.status === 'failed' ? 'negative' : 'positive';
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Gavel className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold">{t('title')}</h3>
            {d && <Badge variant="dot" tone={tone}>{t(`origin.${d.origin}`)}</Badge>}
          </div>
          <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">{t('description')}</p>
        </div>
        {d?.origin === 'workspace' && (
          <Button size="sm" variant="ghost" disabled={remove.isPending}
            onClick={() => { void confirmAsync(t('removeConfirm')).then((ok) => { if (ok) remove.mutate(); }); }}>
            <Trash2 className="h-4 w-4" /> {t('remove')}
          </Button>
        )}
      </div>
      {conn.isLoading && <div className="p-4"><Skeleton className="h-28 rounded-md" /></div>}
      {conn.isError && <p className="p-4 text-sm text-negative">{errorMessage(conn.error)}</p>}
      {d && (
        <div className="flex flex-col gap-4 p-4">
          {d.origin === 'workspace' && (
            <dl className="grid gap-x-6 gap-y-1 text-ui sm:grid-cols-[auto_1fr]">
              <dt className="text-fg-muted">{t('token')}</dt><dd className="font-mono">{d.hint}</dd>
              <dt className="text-fg-muted">{t('lastTest')}</dt>
              <dd>{d.lastTestedAt ? `${fmt.dateTime(new Date(d.lastTestedAt), { dateStyle: 'medium', timeStyle: 'short' })} · ${d.lastTestMessage ?? ''}` : t('never')}</dd>
              {d.updatedByName && <><dt className="text-fg-muted">{t('updatedBy')}</dt><dd>{d.updatedByName}</dd></>}
            </dl>
          )}
          {d.origin === 'none' && <Notice tone="info">{t('noneHint')}</Notice>}
          {d.origin === 'instance' && <Notice tone="info">{t('instanceHint')}</Notice>}
          {result && <Notice tone={result.ok ? 'success' : 'warning'}>{result.message}</Notice>}
          <Form form={form} onSubmit={save} className="flex flex-col gap-3 sm:max-w-xl">
            <FormField form={form} name="token" label={d.origin === 'workspace' ? t('replaceToken') : t('addToken')} hint={t('tokenHint')}>
              {(f) => <Input type="password" autoComplete="off" spellCheck={false} placeholder="••••••••" {...f} />}
            </FormField>
            <FormRootError form={form} />
            <div className="flex flex-wrap gap-2">
              <SubmitButton form={form} size="sm">{t('saveAndTest')}</SubmitButton>
              {d.configured && (
                <Button type="button" size="sm" variant="secondary" disabled={test.isPending} onClick={() => test.mutate()}>
                  <PlugZap className="h-4 w-4" /> {test.isPending ? t('testing') : t('test')}
                </Button>
              )}
            </div>
          </Form>
        </div>
      )}
    </Card>
  );
}
