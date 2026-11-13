'use client';
// Phase 13 — L1: Settings → Intake → Ask Legal. Owners and admins choose the approved knowledge (policy, FAQ and
// playbook projects — never matter projects — plus published playbooks), tone and disclaimer, routing rules that always
// send a question to a lawyer, who may ask, guardrail thresholds, the NDA template, and requester seats.
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFieldArray } from 'react-hook-form';
import { z } from 'zod';
import { BarChart3, ExternalLink, Plus, Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import {
  ASK_LEGAL_ROUTE_TOPICS, ASK_LEGAL_RULE_KINDS, ASK_LEGAL_TONES,
  type AskLegalConfigDTO, type AskLegalKnowledgeOptionsDTO, type AskLegalRequestersDTO, type AskLegalSourceKind,
} from '@edura/shared';
import {
  Badge, Button, Card, Checkbox, ErrorState, Input, Label, Select, SettingsSection, Skeleton, Switch, Textarea, buttonVariants,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';

const lines = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

const ruleSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(ASK_LEGAL_RULE_KINDS),
  keywords: z.string(),
  topic: z.string(),
  threshold: z.string().trim().regex(/^(\d+)?$/, 'validation.number'),
  message: z.string().trim().max(300),
  active: z.boolean(),
}).superRefine((r, ctx) => {
  if (r.kind === 'keyword' && !lines(r.keywords).length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['keywords'], message: 'validation.required' });
  if (r.kind === 'topic' && !r.topic) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['topic'], message: 'validation.required' });
  if (r.kind === 'value_threshold' && !r.threshold) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['threshold'], message: 'validation.required' });
});

const schema = z.object({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(120),
  intro: z.string().trim().max(1000),
  tone: z.enum(ASK_LEGAL_TONES),
  disclaimer: z.string().trim().min(1).max(1000),
  sources: z.record(z.string()),
  playbookIds: z.array(z.string()),
  faqProjectId: z.string(),
  rules: z.array(ruleSchema).max(50),
  internalUsers: z.boolean(),
  requesters: z.boolean(),
  domains: z.string(),
  minCoverage: z.string(),
  ratePerHour: z.string().trim().regex(/^\d+$/, 'validation.number'),
  ndaEnabled: z.boolean(),
  ndaTitle: z.string().trim().min(1).max(160),
  ndaBody: z.string().max(40000),
  ndaLaws: z.string(),
  ndaStandard: z.string(),
  ndaMax: z.string(),
  ndaOneWay: z.boolean(),
  contractReview: z.boolean(),
});
type FormIn = z.input<typeof schema>;

function toForm(c: AskLegalConfigDTO): FormIn {
  return {
    enabled: c.enabled, title: c.title, intro: c.intro, tone: c.tone, disclaimer: c.disclaimer,
    sources: Object.fromEntries(c.sources.map((s) => [s.projectId, s.kind])), playbookIds: c.playbookIds, faqProjectId: c.faqProjectId ?? '',
    rules: c.routingRules.map((r) => ({
      id: r.id, name: r.name, kind: r.kind, keywords: r.keywords.join(', '), topic: r.topic ?? '', threshold: r.threshold ? String(r.threshold) : '',
      message: r.message, active: r.active,
    })),
    internalUsers: c.audience.internalUsers, requesters: c.audience.requesters, domains: c.audience.emailDomains.join('\n'),
    minCoverage: String(c.minCoverage), ratePerHour: String(c.ratePerHour),
    ndaEnabled: c.nda.enabled, ndaTitle: c.nda.title, ndaBody: c.nda.body, ndaLaws: c.nda.allowedGoverningLaws.join('\n'),
    ndaStandard: String(c.nda.standardTermYears), ndaMax: String(c.nda.maxTermYears), ndaOneWay: c.nda.allowOneWay, contractReview: c.contractReview,
  };
}

export function AskLegalSettings() {
  const t = useTranslations('askLegal.settings');
  const cfg = useQuery<AskLegalConfigDTO, ApiError>({ queryKey: ['ask-legal', 'config'], queryFn: () => api.get('/ask-legal/admin/config') });
  const opts = useQuery<AskLegalKnowledgeOptionsDTO, ApiError>({ queryKey: ['ask-legal', 'options'], queryFn: () => api.get('/ask-legal/admin/knowledge-options') });
  return (
    <SettingsSection
      id="ask-legal"
      title={t('title')}
      description={t('description')}
      actions={cfg.data && (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="dot" tone={cfg.data.enabled ? 'positive' : 'neutral'}>{cfg.data.enabled ? t('on') : t('off')}</Badge>
          <Link href="/intake/ask-legal" className={buttonVariants({ variant: 'ghost', size: 'sm' })}><BarChart3 className="h-3.5 w-3.5" aria-hidden />{t('analytics')}</Link>
          <Link href="/ask" className={buttonVariants({ variant: 'ghost', size: 'sm' })}><ExternalLink className="h-3.5 w-3.5" aria-hidden />{t('open')}</Link>
        </div>
      )}
    >
      {cfg.isError || opts.isError
        ? <Card className="p-4"><ErrorState compact title={t('loadFailed')} onRetry={() => { void cfg.refetch(); void opts.refetch(); }} /></Card>
        : !cfg.data || !opts.data ? <Card className="p-4"><Skeleton className="h-64 w-full" /></Card>
          : <ConfigForm config={cfg.data} options={opts.data} />}
      <Requesters />
    </SettingsSection>
  );
}

function ConfigForm({ config, options }: { config: AskLegalConfigDTO; options: AskLegalKnowledgeOptionsDTO }) {
  const t = useTranslations('askLegal.settings');
  const tt = useTranslations('askLegal.routeTopics');
  const qc = useQueryClient();
  const form = useZodForm(schema, { defaultValues: toForm(config) });
  const rules = useFieldArray({ control: form.control, name: 'rules' });
  const sources = form.watch('sources');
  const playbookIds = form.watch('playbookIds');
  const faqChoices = options.projects.filter((p) => sources[p.id] === 'faq');

  const save = async (v: z.output<typeof schema>) => {
    try {
      const body = {
        enabled: v.enabled, title: v.title, intro: v.intro, tone: v.tone, disclaimer: v.disclaimer,
        sources: Object.entries(v.sources).filter(([, k]) => k).map(([projectId, kind]) => ({ projectId, kind: kind as AskLegalSourceKind })),
        playbookIds: v.playbookIds, faqProjectId: v.faqProjectId && v.sources[v.faqProjectId] === 'faq' ? v.faqProjectId : null,
        routingRules: v.rules.map((r) => ({
          id: r.id, name: r.name, kind: r.kind, keywords: r.kind === 'keyword' ? lines(r.keywords) : [], topic: r.kind === 'topic' ? r.topic : null,
          threshold: r.kind === 'value_threshold' && r.threshold ? Number(r.threshold) : null, message: r.message, active: r.active,
        })),
        audience: { internalUsers: v.internalUsers, requesters: v.requesters, emailDomains: lines(v.domains).map((d) => d.toLowerCase()) },
        minCoverage: Number(v.minCoverage), ratePerHour: Number(v.ratePerHour),
        nda: {
          enabled: v.ndaEnabled, title: v.ndaTitle, body: v.ndaBody, allowedGoverningLaws: v.ndaLaws.split('\n').map((x) => x.trim()).filter(Boolean),
          standardTermYears: Number(v.ndaStandard), maxTermYears: Number(v.ndaMax), allowOneWay: v.ndaOneWay, playbookId: config.nda.playbookId,
        },
        contractReview: v.contractReview,
      };
      const saved = await api.put<AskLegalConfigDTO>('/ask-legal/admin/config', body);
      form.reset(toForm(saved));
      qc.setQueryData(['ask-legal', 'config'], saved);
      toast.success(t('saved'));
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : t('saveFailed') });
    }
  };

  const Toggle = ({ name, label, hint }: { name: 'enabled' | 'internalUsers' | 'requesters' | 'ndaEnabled' | 'ndaOneWay' | 'contractReview'; label: string; hint?: string }) => (
    <div className="flex items-start justify-between gap-3">
      <div><Label htmlFor={`al-${name}`} className="text-sm text-fg">{label}</Label>{hint && <p className="mt-0.5 text-xs text-fg-muted">{hint}</p>}</div>
      <Switch id={`al-${name}`} checked={form.watch(name)} onCheckedChange={(v) => form.setValue(name, v, { shouldDirty: true })} />
    </div>
  );
  const years = Array.from({ length: 10 }, (_, i) => i + 1);

  return (
    <Form form={form} onSubmit={save} className="space-y-4">
      <Card className="space-y-4 p-4">
        <Toggle name="enabled" label={t('enable')} hint={t('enableHint')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField form={form} name="title" label={t('pageTitle')} required>{(f) => <Input maxLength={120} {...f} />}</FormField>
          <FormField form={form} name="tone" label={t('tone')}>
            {(f) => <Select {...f}>{ASK_LEGAL_TONES.map((x) => <option key={x} value={x}>{t(`tones.${x}`)}</option>)}</Select>}
          </FormField>
          <FormField form={form} name="intro" label={t('intro')} className="sm:col-span-2">{(f) => <Textarea rows={2} maxLength={1000} {...f} />}</FormField>
          <FormField form={form} name="disclaimer" label={t('disclaimer')} hint={t('disclaimerHint')} required className="sm:col-span-2">{(f) => <Textarea rows={3} maxLength={1000} {...f} />}</FormField>
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        <div><h3 className="font-display text-base">{t('knowledge')}</h3><p className="text-xs text-fg-muted">{t('knowledgeHint')}</p></div>
        {options.projects.length === 0 ? <p className="text-sm text-fg-muted">{t('noProjects')}</p> : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {options.projects.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-fg-subtle">{t('files', { count: p.fileCount })}{p.reason === 'matter' ? ` · ${t('matterProject')}` : ''}</p>
                </div>
                <Select aria-label={t('useAs', { name: p.name })} className="sm:w-40" disabled={!p.eligible} value={sources[p.id] ?? ''}
                  onChange={(e) => form.setValue(`sources.${p.id}`, e.target.value, { shouldDirty: true })}>
                  <option value="">{t('notUsed')}</option>
                  <option value="policy">{t('kinds.policy')}</option>
                  <option value="faq">{t('kinds.faq')}</option>
                  <option value="playbook">{t('kinds.playbook')}</option>
                </Select>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField form={form} name="faqProjectId" label={t('faqProject')} hint={t('faqProjectHint')}>
            {(f) => <Select {...f}><option value="">{t('none')}</option>{faqChoices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}
          </FormField>
          <div>
            <p className="mb-1.5 text-xs font-medium text-fg-muted">{t('playbooks')}</p>
            {options.playbooks.length === 0 ? <p className="text-sm text-fg-muted">{t('noPlaybooks')}</p> : (
              <ul className="space-y-1.5">
                {options.playbooks.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    <Checkbox id={`pb-${p.id}`} disabled={!p.published} checked={playbookIds.includes(p.id)}
                      onCheckedChange={(v) => form.setValue('playbookIds', v === true ? [...playbookIds, p.id] : playbookIds.filter((x) => x !== p.id), { shouldDirty: true })} />
                    <Label htmlFor={`pb-${p.id}`} className="text-sm text-fg">{p.name}{!p.published && <span className="ml-1 text-xs text-fg-subtle">({t('unpublished')})</span>}</Label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h3 className="font-display text-base">{t('rules')}</h3><p className="text-xs text-fg-muted">{t('rulesHint')}</p></div>
          <Button type="button" size="sm" variant="secondary" onClick={() => rules.append({ id: '', name: '', kind: 'keyword', keywords: '', topic: '', threshold: '', message: '', active: true })}>
            <Plus className="h-3.5 w-3.5" aria-hidden />{t('addRule')}
          </Button>
        </div>
        {rules.fields.length === 0 && <p className="text-sm text-fg-muted">{t('noRules')}</p>}
        <ul className="space-y-3">
          {rules.fields.map((r, i) => {
            const kind = form.watch(`rules.${i}.kind`);
            return (
              <li key={r.id} className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-[minmax(0,1fr)_10rem_minmax(0,1fr)_auto]">
                <FormField form={form} name={`rules.${i}.name`} label={t('ruleName')} required>{(f) => <Input maxLength={120} {...f} />}</FormField>
                <FormField form={form} name={`rules.${i}.kind`} label={t('ruleKind')}>
                  {(f) => <Select {...f}>{ASK_LEGAL_RULE_KINDS.map((k) => <option key={k} value={k}>{t(`ruleKinds.${k}`)}</option>)}</Select>}
                </FormField>
                {kind === 'keyword' && <FormField form={form} name={`rules.${i}.keywords`} label={t('keywords')} hint={t('keywordsHint')} required>{(f) => <Input {...f} />}</FormField>}
                {kind === 'topic' && (
                  <FormField form={form} name={`rules.${i}.topic`} label={t('topic')} required>
                    {(f) => <Select {...f}><option value="">{t('chooseTopic')}</option>{ASK_LEGAL_ROUTE_TOPICS.map((x) => <option key={x} value={x}>{tt(x)}</option>)}</Select>}
                  </FormField>
                )}
                {kind === 'value_threshold' && <FormField form={form} name={`rules.${i}.threshold`} label={t('threshold')} hint={t('thresholdHint')} required>{(f) => <Input inputMode="numeric" {...f} />}</FormField>}
                <div className="flex items-end gap-2 pb-1">
                  <Switch aria-label={t('ruleActive')} checked={form.watch(`rules.${i}.active`)} onCheckedChange={(v) => form.setValue(`rules.${i}.active`, v, { shouldDirty: true })} />
                  <Button type="button" variant="ghost" size="icon" aria-label={t('removeRule')} onClick={() => rules.remove(i)}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </div>
                <FormField form={form} name={`rules.${i}.message`} label={t('ruleMessage')} className="sm:col-span-4">{(f) => <Input maxLength={300} placeholder={t('ruleMessagePh')} {...f} />}</FormField>
              </li>
            );
          })}
        </ul>
      </Card>

      <Card className="space-y-4 p-4">
        <div><h3 className="font-display text-base">{t('audience')}</h3><p className="text-xs text-fg-muted">{t('audienceHint')}</p></div>
        <Toggle name="requesters" label={t('requesters')} hint={t('requestersHint')} />
        <Toggle name="internalUsers" label={t('internalUsers')} />
        <FormField form={form} name="domains" label={t('domains')} hint={t('domainsHint')}>{(f) => <Textarea rows={2} placeholder="company.com" {...f} />}</FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField form={form} name="minCoverage" label={t('minCoverage')} hint={t('minCoverageHint')}>
            {(f) => <Select {...f}>{['0.6', '0.7', '0.8', '0.9', '1'].map((x) => <option key={x} value={x}>{Math.round(Number(x) * 100)}%</option>)}</Select>}
          </FormField>
          <FormField form={form} name="ratePerHour" label={t('rate')} hint={t('rateHint')}>{(f) => <Input inputMode="numeric" {...f} />}</FormField>
        </div>
      </Card>

      <Card className="space-y-4 p-4">
        <div><h3 className="font-display text-base">{t('templates')}</h3><p className="text-xs text-fg-muted">{t('templatesHint')}</p></div>
        <Toggle name="ndaEnabled" label={t('ndaEnabled')} />
        {form.watch('ndaEnabled') && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField form={form} name="ndaTitle" label={t('ndaTitle')} required>{(f) => <Input maxLength={160} {...f} />}</FormField>
            <FormField form={form} name="ndaLaws" label={t('ndaLaws')} hint={t('ndaLawsHint')}>{(f) => <Textarea rows={3} {...f} />}</FormField>
            <FormField form={form} name="ndaStandard" label={t('ndaStandard')}>{(f) => <Select {...f}>{years.map((n) => <option key={n} value={n}>{n}</option>)}</Select>}</FormField>
            <FormField form={form} name="ndaMax" label={t('ndaMax')}>{(f) => <Select {...f}>{years.map((n) => <option key={n} value={n}>{n}</option>)}</Select>}</FormField>
            <div className="sm:col-span-2"><Toggle name="ndaOneWay" label={t('ndaOneWay')} /></div>
            <FormField form={form} name="ndaBody" label={t('ndaBody')} hint={t('ndaBodyHint')} className="sm:col-span-2">{(f) => <Textarea rows={5} className="font-mono text-xs" placeholder={t('ndaBodyPh')} {...f} />}</FormField>
          </div>
        )}
        <Toggle name="contractReview" label={t('contractReview')} />
      </Card>

      <FormRootError form={form} />
      <div className="flex justify-end"><SubmitButton form={form}>{t('save')}</SubmitButton></div>
    </Form>
  );
}

function Requesters() {
  const t = useTranslations('askLegal.settings');
  const qc = useQueryClient();
  const list = useQuery<AskLegalRequestersDTO, ApiError>({ queryKey: ['ask-legal', 'requesters'], queryFn: () => api.get('/ask-legal/admin/requesters') });
  const [emails, setEmails] = useState('');
  const [busy, setBusy] = useState(false);
  const invite = async () => {
    setBusy(true);
    try {
      const r = await api.post<AskLegalRequestersDTO & { invited: number; skipped: number }>('/ask-legal/admin/requesters', { emails: lines(emails) });
      qc.setQueryData(['ask-legal', 'requesters'], r);
      setEmails('');
      toast.success(t('invited', { count: r.invited }));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('inviteFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mt-4 space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h3 className="font-display text-base">{t('seats')}</h3><p className="text-xs text-fg-muted">{t('seatsHint')}</p></div>
        {list.data && <Badge tone="neutral">{list.data.cap == null ? t('seatsUnlimited', { used: list.data.used }) : t('seatsUsed', { used: list.data.used, cap: list.data.cap })}</Badge>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Textarea aria-label={t('inviteEmails')} rows={2} placeholder={t('inviteEmailsPh')} value={emails} onChange={(e) => setEmails(e.target.value)} />
        <Button className="sm:self-start" loading={busy} disabled={!lines(emails).length} onClick={() => void invite()}><UserPlus className="h-4 w-4" aria-hidden />{t('invite')}</Button>
      </div>
      {list.data && (list.data.members.length > 0 || list.data.invitations.length > 0) && (
        <ul className="divide-y divide-border rounded-md border border-border text-sm">
          {list.data.members.map((m) => <li key={m.userId} className="flex items-center justify-between gap-2 px-3 py-2"><span className="truncate">{m.name} <span className="text-fg-subtle">{m.email}</span></span></li>)}
          {list.data.invitations.map((i) => <li key={i.id} className="flex items-center justify-between gap-2 px-3 py-2"><span className="truncate text-fg-muted">{i.email}</span><Badge tone="caution">{t('pending')}</Badge></li>)}
        </ul>
      )}
    </Card>
  );
}
