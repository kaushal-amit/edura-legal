'use client';
// Phase 11 — B2: Settings → MCP server. Everyone sees the server URL and how to connect an assistant;
// admins switch connected assistants on or off and restrict client redirect URIs.
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { McpSettingsSchema, type McpSettingsDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { Badge, Card, ErrorState, Notice, SettingsSection, Skeleton, StatusDot, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { CopyButton } from '@/components/developer/shared';
import { PreviewBadge } from '@/components/p11/PreviewBadge'; // Phase 11 — B3
import { useFeatureState } from '@/lib/features';

export const MCP_SETTINGS_KEY = ['mcp-server', 'settings'];

const adminSchema = z.object({
  enabled: z.boolean(),
  patterns: z.string().max(25_000),
}).superRefine((v, ctx) => {
  const lines = v.patterns.split('\n').map((l) => l.trim()).filter(Boolean);
  const parsed = McpSettingsSchema.shape.redirectPatterns.safeParse(lines);
  if (!parsed.success) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['patterns'], message: 'validation.url' });
});

function AdminForm({ settings }: { settings: McpSettingsDTO }) {
  const t = useTranslations('mcpServer.developer');
  const qc = useQueryClient();
  const form = useZodForm(adminSchema, { defaultValues: { enabled: settings.enabled, patterns: settings.redirectPatterns.join('\n') } });
  useEffect(() => { form.reset({ enabled: settings.enabled, patterns: settings.redirectPatterns.join('\n') }); }, [settings, form]);
  const save = useMutation({
    mutationFn: (v: z.output<typeof adminSchema>) => api.put<McpSettingsDTO>('/mcp-server/settings', {
      enabled: v.enabled, redirectPatterns: v.patterns.split('\n').map((l) => l.trim()).filter(Boolean),
    }),
    onSuccess: (s) => { qc.setQueryData(MCP_SETTINGS_KEY, s); toast.success(t('saved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <SettingsSection title={<span className="inline-flex flex-wrap items-center gap-2">{t('adminTitle')}<PreviewBadge /></span>} description={t('adminDescription')}>
      <McpPreviewNotice />
      <Card className="p-4">
        <Form form={form} onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
          <FormField form={form} name="enabled" label={t('enabled')} hint={t('enabledHint')}
            render={({ value, setValue, id }) => (
              <div className="flex items-center gap-3">
                <Switch id={id} checked={value} onCheckedChange={(c) => setValue(c === true)} />
                <span className="text-ui text-fg-muted">{value ? t('statusOn') : t('statusOff')}</span>
              </div>
            )} />
          <FormField form={form} name="patterns" label={t('patterns')} hint={t('patternsHint')}>
            {(f) => <Textarea rows={4} spellCheck={false} className="font-mono text-xs" placeholder="https://claude.ai/api/mcp/auth_callback" {...f} />}
          </FormField>
          <FormRootError form={form} />
          <div><SubmitButton form={form} loading={save.isPending}>{t('save')}</SubmitButton></div>
        </Form>
      </Card>
    </SettingsSection>
  );
}

export function McpServerSection() {
  const t = useTranslations('mcpServer.developer');
  const me = useMe();
  const q = useQuery({ queryKey: MCP_SETTINGS_KEY, queryFn: () => api.get<McpSettingsDTO>('/mcp-server/settings') });
  if (q.isLoading || me.isLoading) return <Skeleton className="h-64" />;
  if (q.isError || !q.data) return <ErrorState compact onRetry={() => void q.refetch()} description={errorMessage(q.error)} />;
  const s = q.data;
  const admin = !!me.data && isAdminRole(me.data.role);

  return (
    <div className="flex flex-col gap-10">
      <SettingsSection title={t('title')} description={t('description')}>
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg-muted">{t('serverUrl')}</span>
            <StatusDot tone={s.enabled ? 'positive' : 'neutral'} label={s.enabled ? t('statusOn') : t('statusOff')} />
          </div>
          <div className="flex items-center gap-2 rounded-md border border-border bg-surface-2 p-2.5">
            <code className="min-w-0 flex-1 select-all break-all font-mono text-sm" data-testid="mcp-server-url">{s.serverUrl}</code>
            <CopyButton value={s.serverUrl} />
          </div>
          {!s.enabled && <Notice tone="neutral">{t('offNotice')}</Notice>}
        </Card>
        <Card className="p-4">
          <h3 className="text-sm font-semibold">{t('stepsTitle')}</h3>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-ui leading-relaxed text-fg-muted">
            <li>{t('step1')}</li>
            <li>{t('step2')}</li>
            <li>{t('step3')}</li>
          </ol>
          <p className="mt-3 text-xs leading-relaxed text-fg-subtle">{t('dataNote')}</p>
        </Card>
      </SettingsSection>

      <SettingsSection title={t('toolsTitle')}>
        <Card>
          <ul className="divide-y divide-border">
            {s.tools.map((tool) => (
              <li key={tool.name} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-4">
                <code className="w-32 shrink-0 font-mono text-xs text-fg">{tool.name}</code>
                <p className="min-w-0 flex-1 text-ui text-fg-muted">{t(`tool_${tool.name}`)}</p>
                <Badge tone="neutral" className="self-start font-mono">{tool.scope}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      </SettingsSection>

      <SettingsSection title={t('technicalTitle')}>
        <Card>
          <dl className="divide-y divide-border text-ui">
            {([
              ['transport', t('transportValue')],
              ['auth', t('authValue')],
              ['tokens', t('tokensValue')],
              ['scopes', s.scopes.map((x) => x.id).join(' · ')],
              ['metadata', s.resourceMetadataUrl],
              ['issuer', s.authorizationServerUrl],
            ] as const).map(([k, v]) => (
              <div key={k} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:gap-4">
                <dt className="w-44 shrink-0 text-xs font-medium text-fg-muted">{t(k)}</dt>
                <dd className="min-w-0 break-all text-fg">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </SettingsSection>

      {admin && <AdminForm settings={s} />}
    </div>
  );
}

/** Phase 11 — B3: MCP server access is a preview feature; explain how to switch it on when it is off. */
function McpPreviewNotice() {
  const t = useTranslations('p11.preview');
  const f = useFeatureState('mcp_server');
  if (f.loading || f.enabled) return null;
  return <Notice tone="info">{t('mcpOff')}</Notice>;
}
