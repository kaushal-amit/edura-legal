'use client';
// Phase 5 — Integrations: Microsoft Teams bot (Azure Bot app id + secret, tenant, acting user, default projects, app
// package download). Owned by agent L.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Copy, Download, Trash2, Users } from 'lucide-react';
import type { MemberDTO, TeamsInstallationDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { z } from 'zod';
import { Badge, Button, Card, Checkbox, Field, Input, Select, Skeleton, Switch, buttonVariants } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { copyText } from './EmailChannelCard';
import { confirmAsync } from '@/components/common/confirm';

const teamsSchema = z.object({
  tenantId: z.string().trim().min(1).max(200),
  botAppId: z.string().trim().min(1).max(200),
  botSecret: z.string().trim(),
  actingUserId: z.string(),
  projectIds: z.array(z.string()),
  enabled: z.boolean(),
});

export function TeamsCard() {
  const t = useTranslations('integrationsL.teams');
  const qc = useQueryClient();
  const inst = useQuery({ queryKey: ['teams', 'installation'], queryFn: () => api.get<TeamsInstallationDTO>('/teams/installation') });
  const remove = useMutation({
    mutationFn: () => api.del('/teams/installation'),
    onSuccess: () => { toast.success(t('disconnected')); qc.invalidateQueries({ queryKey: ['teams'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = inst.data;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Users className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold">Microsoft Teams</h3>
            {d && <Badge variant="dot" tone={d.configured ? (d.enabled ? 'positive' : 'neutral') : 'neutral'}>{d.configured ? (d.enabled ? t('connected') : t('paused')) : t('notConnected')}</Badge>}
          </div>
          <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">
            {t('description')}
          </p>
        </div>
        {d?.configured && <Button size="sm" variant="ghost" onClick={() => { void confirmAsync(t('disconnectConfirm')).then((ok) => { if (ok) remove.mutate(); }); }}><Trash2 className="h-4 w-4" /> {t('disconnect')}</Button>}
      </div>
      {inst.isLoading && <div className="p-4"><Skeleton className="h-40 rounded-md" /></div>}
      {inst.isError && <p className="p-4 text-sm text-negative">{errorMessage(inst.error)}</p>}
      {d && <TeamsForm d={d} />}
    </Card>
  );
}

function TeamsForm({ d }: { d: TeamsInstallationDTO }) {
  const t = useTranslations('integrationsL.teams');
  const qc = useQueryClient();
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => api.get<{ members: MemberDTO[] }>('/admin/members') });
  const projects = useProjects();
  const [appName, setAppName] = useState('Edura Legal');
  const schema = teamsSchema.superRefine((v, ctx) => {
    if (!d.configured && !v.botSecret) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['botSecret'], message: 'validation.required' });
  });
  const valuesOf = (r: TeamsInstallationDTO) => ({
    tenantId: r.tenantId ?? '', botAppId: r.botAppId ?? '', botSecret: '', actingUserId: r.actingUser?.id ?? '',
    projectIds: r.defaultProjects.map((p) => p.id), enabled: r.configured ? r.enabled : true,
  });
  const form = useZodForm(schema, { defaultValues: valuesOf(d) });
  const save = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.put<TeamsInstallationDTO>('/teams/installation', {
      tenantId: v.tenantId, botAppId: v.botAppId, ...(v.botSecret ? { botSecret: v.botSecret } : {}),
      actingUserId: v.actingUserId || null, defaultProjectIds: v.projectIds, enabled: v.enabled,
    }),
    onSuccess: (r) => { form.reset(valuesOf(r)); qc.setQueryData(['teams', 'installation'], r); toast.success(t('saved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const eligible = (members.data?.members ?? []).filter((m) => m.role !== 'guest');
  const projectIds = form.watch('projectIds');
  return (
    <>
      <Form form={form} className="grid gap-4 p-4 md:grid-cols-2" onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
        <Field
          label={t('messagingEndpoint')} htmlFor="teams-url" className="md:col-span-2"
          hint={d.endpointIsHttps ? t('endpointHint') : t('endpointHttpsHint')}
        >
          <div className="flex gap-2">
            <Input id="teams-url" readOnly value={d.messagingEndpoint} className="font-mono text-xs" />
            <Button type="button" variant="secondary" aria-label={t('copyUrl')} onClick={() => copyText(d.messagingEndpoint, t('urlCopied'), t('copyFailed'))}><Copy className="h-4 w-4" /></Button>
          </div>
        </Field>
        <FormField form={form} name="tenantId" label={t('tenantId')} hint={t('tenantIdHint')} required>
          {(f) => <Input autoComplete="off" placeholder="00000000-0000-0000-0000-000000000000" {...f} />}
        </FormField>
        <FormField form={form} name="botAppId" label={t('appId')} hint={t('appIdHint')} required>
          {(f) => <Input autoComplete="off" placeholder="00000000-0000-0000-0000-000000000000" {...f} />}
        </FormField>
        <FormField form={form} name="botSecret" label={t('clientSecret')} hint={d.configured ? t('configuredHint') : t('clientSecretHint')} required={!d.configured}>
          {(f) => <Input type="password" autoComplete="off" placeholder={d.configured ? t('configuredPlaceholder') : t('secretValue')} {...f} />}
        </FormField>
        <FormField form={form} name="actingUserId" label={t('actsAs')} hint={t('actsAsHint')}>
          {(f) => (
            <Select {...f}>
              <option value="">{t('chooseMember')}</option>
              {eligible.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
            </Select>
          )}
        </FormField>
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
          <label className="flex items-center gap-2 text-sm"><Switch checked={form.watch('enabled')} onCheckedChange={(v) => form.setValue('enabled', v, { shouldDirty: true })} aria-label={t('botEnabled')} /> {t('botEnabled')}</label>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-fg-muted">{d.lastActivityAt ? t('lastActivity', { when: new Date(d.lastActivityAt).toLocaleString() }) : t('noActivity')}</p>
            <SubmitButton form={form}>{d.configured ? t('save') : t('connectTeams')}</SubmitButton>
          </div>
        </div>
      </Form>
      {d.configured && (
        <div className="mx-4 mb-4 flex flex-wrap items-end gap-2 rounded-md border border-border p-3">
          <Field label={t('appName')} htmlFor="teams-name" className="min-w-48 flex-1">
            <Input id="teams-name" maxLength={30} value={appName} onChange={(e) => setAppName(e.target.value)} />
          </Field>
          <a
            href={api.url(`/teams/manifest?name=${encodeURIComponent(appName.trim() || 'Edura Legal')}`)} download
            className={buttonVariants({ variant: 'secondary', className: 'whitespace-nowrap' })}
          >
            <Download className="h-4 w-4" aria-hidden /> {t('downloadPackage')}
          </a>
          <p className="w-full text-xs text-fg-muted">{t('uploadHint')}</p>
        </div>
      )}
    </>
  );
}
