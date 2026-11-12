'use client';
// Phase 4 — Integrations: Slack bot (bot token + signing secret, acting user, default projects). Owned by agent X.
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Copy, MessageSquare, Trash2 } from 'lucide-react';
import type { MemberDTO, SlackInstallationDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { copyText } from './EmailChannelCard';
import { confirmAsync } from '@/components/common/confirm';

const slackSchema = z.object({
  botToken: z.string().trim(),
  signingSecret: z.string().trim(),
  actingUserId: z.string(),
  projectIds: z.array(z.string()),
  enabled: z.boolean(),
});

export function SlackCard() {
  const t = useTranslations('integrationsL.slack');
  const qc = useQueryClient();
  const inst = useQuery({ queryKey: ['slack', 'installation'], queryFn: () => api.get<SlackInstallationDTO>('/slack/installation') });
  const remove = useMutation({
    mutationFn: () => api.del('/slack/installation'),
    onSuccess: () => { toast.success(t('disconnected')); qc.invalidateQueries({ queryKey: ['slack'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = inst.data;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquare className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold">Slack</h3>
            {d && <Badge variant="dot" tone={d.configured ? (d.enabled ? 'positive' : 'neutral') : 'neutral'}>{d.configured ? (d.enabled ? `${t('connected')}${d.teamName ? ` · ${d.teamName}` : ''}` : t('paused')) : t('notConnected')}</Badge>}
          </div>
          <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">
            {t('description')}
          </p>
        </div>
        {d?.configured && <Button size="sm" variant="ghost" onClick={() => { void confirmAsync(t('disconnectConfirm')).then((ok) => { if (ok) remove.mutate(); }); }}><Trash2 className="h-4 w-4" /> {t('disconnect')}</Button>}
      </div>
      {inst.isLoading && <div className="p-4"><Skeleton className="h-40 rounded-md" /></div>}
      {inst.isError && <p className="p-4 text-sm text-negative">{errorMessage(inst.error)}</p>}
      {d && <SlackForm d={d} />}
    </Card>
  );
}

function SlackForm({ d }: { d: SlackInstallationDTO }) {
  const t = useTranslations('integrationsL.slack');
  const qc = useQueryClient();
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => api.get<{ members: MemberDTO[] }>('/admin/members') });
  const projects = useProjects();
  const schema = slackSchema.superRefine((v, ctx) => {
    // The first connection needs both secrets; afterwards a blank field keeps the stored one.
    if (!d.configured && !v.botToken) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['botToken'], message: 'validation.required' });
    if (!d.configured && !v.signingSecret) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signingSecret'], message: 'validation.required' });
  });
  const form = useZodForm(schema, {
    defaultValues: {
      botToken: '', signingSecret: '', actingUserId: d.actingUser?.id ?? '',
      projectIds: d.defaultProjects.map((p) => p.id), enabled: d.configured ? d.enabled : true,
    },
  });
  const save = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.put<SlackInstallationDTO>('/slack/installation', {
      ...(v.botToken ? { botToken: v.botToken } : {}),
      ...(v.signingSecret ? { signingSecret: v.signingSecret } : {}),
      actingUserId: v.actingUserId || null, defaultProjectIds: v.projectIds, enabled: v.enabled,
    }),
    onSuccess: (r) => {
      form.reset({ botToken: '', signingSecret: '', actingUserId: r.actingUser?.id ?? '', projectIds: r.defaultProjects.map((p) => p.id), enabled: r.configured ? r.enabled : true });
      qc.setQueryData(['slack', 'installation'], r);
      toast.success(r.teamName ? t('savedTeam', { team: r.teamName }) : t('saved'));
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const eligible = (members.data?.members ?? []).filter((m) => m.role !== 'guest');
  const projectIds = form.watch('projectIds');
  return (
    <Form form={form} className="grid gap-4 p-4 md:grid-cols-2" onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
      <Field label={t('requestUrl')} htmlFor="slack-url" className="md:col-span-2" hint={t('requestUrlHint')}>
        <div className="flex gap-2">
          <Input id="slack-url" readOnly value={d.eventsUrl} className="font-mono text-xs" />
          <Button type="button" variant="secondary" aria-label={t('copyUrl')} onClick={() => copyText(d.eventsUrl, t('urlCopied'), t('copyFailed'))}><Copy className="h-4 w-4" /></Button>
        </div>
      </Field>
      <FormField form={form} name="botToken" label={t('botToken')} hint={d.configured ? t('configuredHint') : t('botTokenHint')} required={!d.configured}>
        {(f) => <Input type="password" autoComplete="off" placeholder={d.configured ? t('configuredPlaceholder') : 'xoxb-…'} {...f} />}
      </FormField>
      <FormField form={form} name="signingSecret" label={t('signingSecret')} hint={d.configured ? t('configuredHint') : t('signingSecretHint')} required={!d.configured}>
        {(f) => <Input type="password" autoComplete="off" placeholder={d.configured ? t('configuredPlaceholder') : t('signingSecret')} {...f} />}
      </FormField>
      <FormField form={form} name="actingUserId" label={t('actsAs')} hint={t('actsAsHint')}>
        {(f) => (
          <Select {...f}>
            <option value="">{t('chooseMember')}</option>
            {eligible.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
          </Select>
        )}
      </FormField>
      <div className="flex items-end">
        <label className="flex items-center gap-2 text-sm"><Switch checked={form.watch('enabled')} onCheckedChange={(v) => form.setValue('enabled', v, { shouldDirty: true })} aria-label={t('botEnabled')} /> {t('botEnabled')}</label>
      </div>
      <fieldset className="md:col-span-2">
        <legend className="mb-1.5 text-xs font-medium text-fg-muted">{t('defaultProjects')}</legend>
        {projects.isLoading && <Skeleton className="h-10" />}
        <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto rounded-md border border-border p-2">
          {(projects.data ?? []).map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={projectIds.includes(p.id)} onCheckedChange={(v) => form.setValue('projectIds', v ? [...projectIds, p.id] : projectIds.filter((x) => x !== p.id), { shouldDirty: true })} aria-label={p.name} />
              <span className="truncate">{p.name}</span>
            </label>
          ))}
          {projects.data?.length === 0 && <p className="text-xs text-fg-muted">{t('noProjects')}</p>}
        </div>
      </fieldset>
      <FormRootError form={form} className="md:col-span-2" />
      <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-2">
        <p className="text-xs text-fg-muted">{d.lastEventAt ? t('lastEvent', { when: new Date(d.lastEventAt).toLocaleString() }) : t('noEvents')}</p>
        <SubmitButton form={form}>{d.configured ? t('save') : t('connectSlack')}</SubmitButton>
      </div>
    </Form>
  );
}
