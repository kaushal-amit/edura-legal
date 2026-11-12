'use client';
// Phase 4 — Integrations: Slack bot (bot token + signing secret, acting user, default projects). Owned by agent X.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Copy, MessageSquare, Trash2 } from 'lucide-react';
import type { MemberDTO, SlackInstallationDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { copyText } from './EmailChannelCard';

export function SlackCard() {
  const t = useTranslations('integrationsL.slack');
  const qc = useQueryClient();
  const inst = useQuery({ queryKey: ['slack', 'installation'], queryFn: () => api.get<SlackInstallationDTO>('/slack/installation') });
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => api.get<{ members: MemberDTO[] }>('/admin/members') });
  const projects = useProjects();
  const [botToken, setBotToken] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [actingUserId, setActingUserId] = useState<string>('');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!inst.data) return;
    setActingUserId(inst.data.actingUser?.id ?? '');
    setProjectIds(inst.data.defaultProjects.map((p) => p.id));
    setEnabled(inst.data.configured ? inst.data.enabled : true);
  }, [inst.data]);

  const save = useMutation({
    mutationFn: () => api.put<SlackInstallationDTO>('/slack/installation', {
      ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
      ...(signingSecret.trim() ? { signingSecret: signingSecret.trim() } : {}),
      actingUserId: actingUserId || null, defaultProjectIds: projectIds, enabled,
    }),
    onSuccess: (r) => { setBotToken(''); setSigningSecret(''); qc.setQueryData(['slack', 'installation'], r); toast.success(r.teamName ? t('savedTeam', { team: r.teamName }) : t('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/slack/installation'),
    onSuccess: () => { toast.success(t('disconnected')); qc.invalidateQueries({ queryKey: ['slack'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = inst.data;
  const eligible = (members.data?.members ?? []).filter((m) => m.role !== 'guest');
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquare className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="font-display text-lg leading-tight">Slack</h3>
            {d && <Badge tone={d.configured ? (d.enabled ? 'positive' : 'neutral') : 'neutral'}>{d.configured ? (d.enabled ? `${t('connected')}${d.teamName ? ` · ${d.teamName}` : ''}` : t('paused')) : t('notConnected')}</Badge>}
          </div>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-fg-muted">
            {t('description')}
          </p>
        </div>
        {d?.configured && <Button size="sm" variant="ghost" onClick={() => { if (confirm(t('disconnectConfirm'))) remove.mutate(); }}><Trash2 className="h-4 w-4" /> {t('disconnect')}</Button>}
      </div>
      {inst.isLoading && <div className="p-4"><Skeleton className="h-40 rounded-md" /></div>}
      {inst.isError && <p className="p-4 text-sm text-negative">{errorMessage(inst.error)}</p>}
      {d && (
        <form className="grid gap-4 p-4 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label={t('requestUrl')} htmlFor="slack-url" className="md:col-span-2" hint={t('requestUrlHint')}>
            <div className="flex gap-2">
              <Input id="slack-url" readOnly value={d.eventsUrl} className="font-mono text-xs" />
              <Button type="button" variant="outline" aria-label={t('copyUrl')} onClick={() => copyText(d.eventsUrl, t('urlCopied'), t('copyFailed'))}><Copy className="h-4 w-4" /></Button>
            </div>
          </Field>
          <Field label={t('botToken')} htmlFor="slack-token" hint={d.configured ? t('configuredHint') : t('botTokenHint')}>
            <Input id="slack-token" type="password" autoComplete="off" placeholder={d.configured ? t('configuredPlaceholder') : 'xoxb-…'} value={botToken} onChange={(e) => setBotToken(e.target.value)} />
          </Field>
          <Field label={t('signingSecret')} htmlFor="slack-secret" hint={d.configured ? t('configuredHint') : t('signingSecretHint')}>
            <Input id="slack-secret" type="password" autoComplete="off" placeholder={d.configured ? t('configuredPlaceholder') : t('signingSecret')} value={signingSecret} onChange={(e) => setSigningSecret(e.target.value)} />
          </Field>
          <Field label={t('actsAs')} htmlFor="slack-acting" hint={t('actsAsHint')}>
            <Select id="slack-acting" value={actingUserId} onChange={(e) => setActingUserId(e.target.value)}>
              <option value="">{t('chooseMember')}</option>
              {eligible.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
            </Select>
          </Field>
          <div className="flex items-end">
            <label className="flex items-center gap-2 text-sm"><Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t('botEnabled')} /> {t('botEnabled')}</label>
          </div>
          <fieldset className="md:col-span-2">
            <legend className="mb-1.5 text-xs font-medium text-fg-muted">{t('defaultProjects')}</legend>
            {projects.isLoading && <Skeleton className="h-10" />}
            <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto rounded-md border border-border p-2">
              {(projects.data ?? []).map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={projectIds.includes(p.id)} onCheckedChange={(v) => setProjectIds((ids) => (v ? [...ids, p.id] : ids.filter((x) => x !== p.id)))} aria-label={p.name} />
                  <span className="truncate">{p.name}</span>
                </label>
              ))}
              {projects.data?.length === 0 && <p className="text-xs text-fg-muted">{t('noProjects')}</p>}
            </div>
          </fieldset>
          <div className="flex items-center justify-between gap-2 md:col-span-2">
            <p className="text-xs text-fg-muted">{d.lastEventAt ? t('lastEvent', { when: new Date(d.lastEventAt).toLocaleString() }) : t('noEvents')}</p>
            <Button type="submit" loading={save.isPending}>{d.configured ? t('save') : t('connectSlack')}</Button>
          </div>
        </form>
      )}
    </Card>
  );
}
