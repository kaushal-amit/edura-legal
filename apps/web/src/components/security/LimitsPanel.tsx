'use client';
// Phase 5 — usage limits per workspace, user or feature, with current usage against each limit.
import { useState } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import type { CreateUsageLimitInput, UsageLimitDTO, UsageLimitsResponseDTO, UsageLimitScope } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Dialog, DialogContent, EmptyState, ErrorState, Input, Select, Skeleton, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { Meter, fmtDateTime, fmtNumber, fmtUsd } from './shared';
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { SettingsSection } from '@/components/ui';

const limitSchema = z.object({
  scope: z.enum(['workspace', 'user', 'feature']),
  subject: z.string(),
  period: z.enum(['day', 'month']),
  action: z.enum(['warn', 'block']),
  tokens: z.string().trim().refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) >= 1), { message: 'validation.number' }),
  cost: z.string().trim().refine((v) => v === '' || (!Number.isNaN(Number(v)) && Number(v) >= 0), { message: 'validation.number' }),
}).superRefine((v, ctx) => {
  if (v.scope !== 'workspace' && !v.subject) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['subject'], message: 'validation.choose' });
  if (!v.tokens && !v.cost) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tokens'], message: 'validation.required' });
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['cost'], message: 'validation.required' });
  }
});

function NewLimit({ data, onDone }: { data: UsageLimitsResponseDTO; onDone: () => void }) {
  const t = useTranslations('securityL.limits');
  const qc = useQueryClient();
  const form = useZodForm(limitSchema, { defaultValues: { scope: 'workspace' as UsageLimitScope, subject: '', period: 'month' as const, action: 'block' as const, tokens: '', cost: '' } });
  const scope = form.watch('scope');
  const create = useMutation({
    mutationFn: (v: z.output<typeof limitSchema>) => api.post<UsageLimitDTO>('/security/limits', {
      scope: v.scope, subject: v.scope === 'workspace' ? null : v.subject, period: v.period, action: v.action, enabled: true,
      maxTokens: v.tokens ? Math.round(Number(v.tokens)) : null, maxCostUsd: v.cost ? Number(v.cost) : null,
    } satisfies CreateUsageLimitInput),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['security', 'limits'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(t('added')); onDone(); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField form={form} name="scope" label={t('appliesTo')}>
          {(f) => (
            <Select {...f} onChange={(e) => { void f.onChange(e); form.setValue('subject', ''); }}>
              <option value="workspace">{t('wholeWorkspace')}</option><option value="user">{t('onePerson')}</option><option value="feature">{t('oneFeature')}</option>
            </Select>
          )}
        </FormField>
        {scope === 'user' && (
          <FormField form={form} name="subject" label={t('person')}>
            {(f) => <Select {...f}><option value="">{t('choose')}</option>{data.members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}</Select>}
          </FormField>
        )}
        {scope === 'feature' && (
          <FormField form={form} name="subject" label={t('feature')}>
            {(f) => <Select {...f}><option value="">{t('choose')}</option>{data.features.map((x) => <option key={x} value={x}>{x}</option>)}</Select>}
          </FormField>
        )}
        <FormField form={form} name="period" label={t('period')}>
          {(f) => <Select {...f}><option value="day">{t('perDay')}</option><option value="month">{t('perMonth')}</option></Select>}
        </FormField>
        <FormField form={form} name="action" label={t('whenReached')}>
          {(f) => <Select {...f}><option value="block">{t('blockRequests')}</option><option value="warn">{t('warnAdmins')}</option></Select>}
        </FormField>
        <FormField form={form} name="tokens" label={t('maxTokens')} hint={t('maxTokensHint')}>
          {(f) => <Input inputMode="numeric" placeholder={t('maxTokensPlaceholder')} {...f} />}
        </FormField>
        <FormField form={form} name="cost" label={t('maxCost')} hint={t('maxCostHint')}>
          {(f) => <Input inputMode="decimal" placeholder={t('maxCostPlaceholder')} {...f} />}
        </FormField>
      </div>
      <FormRootError form={form} />
      <div className="flex justify-end"><SubmitButton form={form}>{t('addLimit')}</SubmitButton></div>
    </Form>
  );
}

export function LimitsPanel() {
  const t = useTranslations('securityL.limits');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'limits'], queryFn: () => api.get<UsageLimitsResponseDTO>('/security/limits'), refetchInterval: 60_000 });
  const [open, setOpen] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['security', 'limits'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); };
  const toggle = useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch(`/security/limits/${id}`, { enabled }), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/security/limits/${id}`), onSuccess: () => { refresh(); toast.success(t('removed')); }, onError: (e) => toast.error(errorMessage(e)) });

  return (
    <SettingsSection
        title={t('title')}
        description={t('description')}
        actions={q.data && <Button size="sm" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> {t('addLimit')}</Button>}>
      {q.isLoading ? <Skeleton className="h-40 rounded-lg" /> : q.isError || !q.data ? (
        <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !q.data.limits.length ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} action={<Button onClick={() => setOpen(true)}>{t('addLimit')}</Button>} />
      ) : (
        <TableContainer>
          <Table className="min-w-[640px]">
            <TableHeader><TableRow><TableHead>{t('colScope')}</TableHead><TableHead>{t('colLimit')}</TableHead><TableHead>{t('colUsed')}</TableHead><TableHead>{t('colResets')}</TableHead><TableHead>{t('colOn')}</TableHead><TableHead><span className="sr-only">{t('colActions')}</span></TableHead></TableRow></TableHeader>
            <TableBody>
              {q.data.limits.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <div className="font-medium">{l.scope === 'workspace' ? t('workspace') : l.subjectLabel}</div>
                    <div className="text-xs text-fg-subtle">{l.scope === 'workspace' ? '' : l.scope === 'user' ? t('scopePerson') : t('scopeFeature')} · {l.period === 'day' ? t('perDayShort') : l.period === 'month' ? t('perMonthShort') : t('perPeriod', { period: l.period })}</div>
                  </TableCell>
                  <TableCell>
                    <div>{[l.maxTokens != null ? t('tokensCount', { n: fmtNumber(l.maxTokens) }) : null, l.maxCostUsd != null ? fmtUsd(l.maxCostUsd) : null].filter(Boolean).join(' / ')}</div>
                    <Badge variant="dot" tone={l.action === 'block' ? 'caution' : 'neutral'}>{l.action === 'block' ? t('blocks') : t('warns')}</Badge>
                  </TableCell>
                  <TableCell>
                    <Meter ratio={l.ratio} label={`${t('tokensCount', { n: fmtNumber(l.usage.tokens) })} · ${fmtUsd(l.usage.costUsd)}${l.exceeded ? ` · ${t('reached')}` : ` · ${Math.round(l.ratio * 100)}%`}`} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-fg-muted">{fmtDateTime(l.usage.resetAt)}</TableCell>
                  <TableCell><Switch checked={l.enabled} onCheckedChange={(v) => toggle.mutate({ id: l.id, enabled: v })} aria-label={t('enabled')} /></TableCell>
                  <TableCell><Button variant="ghost" size="icon" aria-label={t('removeLimit')} onClick={() => remove.mutate(l.id)}><Trash2 className="h-4 w-4" /></Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('addTitle')} className="max-w-xl">
          {q.data && <NewLimit data={q.data} onDone={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}
