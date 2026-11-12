'use client';
// Phase 7 — G: Settings → Features, and Settings → Experience (branding, notice banner, agents export).
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ImagePlus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  ACCENT_COLOR_RE, LOGO_MAX_BYTES, NOTICE_LEVELS,
  type AdminFeatureDTO, type BrandingDTO, type FeatureKey, type FeatureScope, type GroupDTO, type NoticeDTO, type NoticeLevel,
} from '@edura/shared';
import { z } from 'zod';
import { Badge, Button, Card, Checkbox, ErrorState, Input, Select, SettingsCard, SettingsSection, Skeleton, Switch, Textarea, buttonVariants } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FEATURES_QUERY_KEY } from '@/lib/features';
import { errorMessage } from '@/lib/hooks';
import { BRANDING_KEY, NOTICE_KEY } from '@/components/shell/WorkspaceExperience';
import { PreviewBadge } from '@/components/p11/PreviewBadge'; // Phase 11 — B3
import { PreviewTermsCard } from '@/components/p11/PreviewTermsCard'; // Phase 11 — B3
import Link from 'next/link';

// ───────────────────────── Features ─────────────────────────

interface Draft { enabled: boolean; scope: FeatureScope; groupIds: string[] }

export function FeaturesSection() {
  const tr = useTranslations('adminP7');
  const tp = useTranslations('p11.preview');
  const qc = useQueryClient();
  const features = useQuery({ queryKey: ['admin-features'], queryFn: () => api.get<AdminFeatureDTO[]>('/admin/features') });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<GroupDTO[]>('/groups') });
  const [draft, setDraft] = React.useState<Record<string, Draft>>({});

  React.useEffect(() => {
    if (features.data) setDraft(Object.fromEntries(features.data.map((f) => [f.key, { enabled: f.enabled, scope: f.scope, groupIds: f.groupIds }])));
  }, [features.data]);

  const dirty = (features.data ?? []).filter((f) => {
    const d = draft[f.key];
    return d && (d.enabled !== f.enabled || d.scope !== f.scope || JSON.stringify([...d.groupIds].sort()) !== JSON.stringify([...f.groupIds].sort()));
  });
  const invalid = dirty.some((f) => draft[f.key]!.enabled && draft[f.key]!.scope === 'groups' && draft[f.key]!.groupIds.length === 0);

  const save = useMutation({
    mutationFn: () => api.put<AdminFeatureDTO[]>('/admin/features', {
      features: dirty.map((f) => ({
        key: f.key, enabled: draft[f.key]!.enabled, scope: draft[f.key]!.scope,
        groupIds: draft[f.key]!.scope === 'groups' ? draft[f.key]!.groupIds : [],
      })),
    }),
    onSuccess: (data) => {
      qc.setQueryData(['admin-features'], data);
      qc.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
      toast.success(tr('features.saved'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const patch = (key: FeatureKey, p: Partial<Draft>) => setDraft((d) => ({ ...d, [key]: { ...d[key]!, ...p } }));

  return (
    <SettingsSection title={tr('features.title')} description={tr('features.subtitle')}>
      {features.isLoading ? (
        <div className="space-y-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
      ) : features.isError ? (
        <ErrorState title={tr('features.title')} description={errorMessage(features.error)} onRetry={() => features.refetch()} />
      ) : (
        <>
          <PreviewTermsCard />
          <SettingsCard>
            {(features.data ?? []).map((f) => {
              const d = draft[f.key];
              if (!d) return null;
              // Phase 11 — B3: preview features need the terms accepted; some features need an optional AI service.
              const termsBlocked = f.stage === 'preview' && !f.previewTermsAccepted && !d.enabled;
              const pending = f.servicesPending ?? [];
              return (
                <div key={f.key} className="flex flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {f.label}
                        {f.stage === 'preview' && <PreviewBadge />}
                        {!f.customized && <Badge variant="outline">{tr('features.default')}</Badge>}
                      </div>
                      <p className="mt-0.5 text-ui text-fg-muted">{f.description}</p>
                      {termsBlocked && <p className="mt-1 text-xs text-caution">{tp('needsTerms')}</p>}
                      {pending.length > 0 && d.enabled && (
                        <p className="mt-1 text-xs text-caution">{tp('servicePending')} <Link href="/settings?tab=ai-services" className="text-accent hover:underline">{tp('openServices')}</Link></p>
                      )}
                    </div>
                    <Switch checked={d.enabled} disabled={termsBlocked} onCheckedChange={(v) => patch(f.key, { enabled: v })} aria-label={tr('features.toggle', { name: f.label })} />
                  </div>
                  {d.enabled && (
                    <div className="flex flex-col gap-2 pl-0 sm:pl-1">
                      <Select value={d.scope} onChange={(e) => patch(f.key, { scope: e.target.value as FeatureScope })} aria-label={tr('features.scopeLabel', { name: f.label })} className="w-60">
                        <option value="workspace">{tr('features.scopeWorkspace')}</option>
                        <option value="groups">{tr('features.scopeGroups')}</option>
                      </Select>
                      {d.scope === 'groups' && (
                        <div className="flex flex-wrap gap-x-5 gap-y-2">
                          {groups.isLoading && <Skeleton className="h-5 w-40" />}
                          {(groups.data ?? []).length === 0 && !groups.isLoading && <p className="text-ui text-fg-muted">{tr('features.noGroups')}</p>}
                          {(groups.data ?? []).map((g) => (
                            <label key={g.id} className="flex items-center gap-2 text-ui">
                              <Checkbox
                                checked={d.groupIds.includes(g.id)}
                                onCheckedChange={(v) => patch(f.key, { groupIds: v ? [...d.groupIds, g.id] : d.groupIds.filter((x) => x !== g.id) })}
                                aria-label={g.name}
                              />
                              {g.name}
                            </label>
                          ))}
                          {d.groupIds.length === 0 && (groups.data ?? []).length > 0 && <p className="w-full text-xs text-caution">{tr('features.pickGroup')}</p>}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </SettingsCard>
          <div className="flex items-center justify-end gap-3">
            {dirty.length > 0 && <span className="text-ui text-fg-muted">{tr('features.unsaved', { count: dirty.length })}</span>}
            <Button onClick={() => save.mutate()} loading={save.isPending} disabled={dirty.length === 0 || invalid}>{tr('features.save')}</Button>
          </div>
        </>
      )}
    </SettingsSection>
  );
}

// ───────────────────────── Experience: branding, notice, agents export ─────────────────────────

export function ExperienceSection() {
  const tr = useTranslations('adminP7');
  return (
    <div className="flex flex-col gap-10">
      <BrandingCard />
      <NoticeCard />
      <SettingsSection
        title={tr('agentsExport.title')}
        description={tr('agentsExport.subtitle')}
        actions={<a href={api.url('/admin/agents/export.csv')} download className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Download className="h-4 w-4" />{tr('agentsExport.download')}</a>}
      />
    </div>
  );
}

const brandingSchema = z.object({
  displayName: z.string().trim().max(80),
  accentColor: z.string().trim().refine((v) => v === '' || ACCENT_COLOR_RE.test(v), { message: 'validation.hexColor' }),
  loginMessage: z.string().trim().max(500),
});
const brandingValues = (b: BrandingDTO) => ({ displayName: b.displayName, accentColor: b.accentColor, loginMessage: b.loginMessage });

function BrandingCard() {
  const tr = useTranslations('adminP7');
  const branding = useQuery({ queryKey: BRANDING_KEY, queryFn: () => api.get<BrandingDTO>('/branding') });
  if (branding.isError) return <ErrorState title={tr('branding.title')} description={errorMessage(branding.error)} onRetry={() => branding.refetch()} />;
  if (!branding.data) return <div className="space-y-3"><Skeleton className="h-7 w-48" /><Skeleton className="h-80 rounded-lg" /></div>;
  return <BrandingForm branding={branding.data} />;
}

function BrandingForm({ branding }: { branding: BrandingDTO }) {
  const tr = useTranslations('adminP7');
  const qc = useQueryClient();
  const form = useZodForm(brandingSchema, { defaultValues: brandingValues(branding) });
  const fileRef = React.useRef<HTMLInputElement>(null);
  const accent = form.watch('accentColor');

  const done = (b: BrandingDTO, msg: string) => { qc.setQueryData(BRANDING_KEY, b); toast.success(msg); };
  const save = useMutation({
    mutationFn: (v: z.output<typeof brandingSchema>) => api.put<BrandingDTO>('/admin/branding', v),
    onSuccess: (b) => { done(b, tr('branding.saved')); form.reset(brandingValues(b)); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return fetch('/api/admin/branding/logo', { method: 'POST', credentials: 'include', body: fd }).then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(typeof body?.message === 'string' ? body.message : r.statusText);
        return body as BrandingDTO;
      });
    },
    onSuccess: (b) => done(b, tr('branding.logoSaved')),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const removeLogo = useMutation({
    mutationFn: () => api.del<BrandingDTO>('/admin/branding/logo'),
    onSuccess: (b) => done(b, tr('branding.logoRemoved')),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > LOGO_MAX_BYTES) { toast.error(tr('branding.logoTooBig', { kb: Math.round(LOGO_MAX_BYTES / 1024) })); return; }
    upload.mutate(f);
  };

  return (
    <SettingsSection title={tr('branding.title')} description={tr('branding.subtitle')}>
      <Form form={form} onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
        <Card className="flex flex-col gap-5 p-5">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex h-14 w-28 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-2">
              {branding.logoUrl
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={branding.logoUrl} alt={tr('branding.logoAlt')} className="max-h-12 max-w-full object-contain" />
                : <span className="text-2xs text-fg-subtle">{tr('branding.noLogo')}</span>}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={onFile} aria-label={tr('branding.upload')} />
            <Button type="button" variant="secondary" size="sm" onClick={() => fileRef.current?.click()} loading={upload.isPending}><ImagePlus className="h-4 w-4" />{tr('branding.upload')}</Button>
            {branding.hasLogo && (
              <Button type="button" variant="ghost" size="sm" onClick={() => removeLogo.mutate()} loading={removeLogo.isPending}><Trash2 className="h-4 w-4" />{tr('branding.removeLogo')}</Button>
            )}
            <p className="w-full text-xs text-fg-subtle">{tr('branding.logoHint', { kb: Math.round(LOGO_MAX_BYTES / 1024) })}</p>
          </div>
          <FormField form={form} name="displayName" label={tr('branding.displayName')} hint={tr('branding.displayNameHint')}>
            {(f) => <Input maxLength={80} placeholder="Edura" {...f} />}
          </FormField>
          <FormField form={form} name="accentColor" label={tr('branding.accent')} hint={tr('branding.accentHint')}
            render={({ value, setValue, invalid, id }) => (
              <div className="flex items-center gap-3">
                <input
                  type="color" aria-label={tr('branding.accentPicker')} value={ACCENT_COLOR_RE.test(value) ? value : '#0f766e'}
                  onChange={(e) => setValue(e.target.value)} className="h-8 w-12 cursor-pointer rounded-md border border-border bg-surface p-1"
                />
                <Input id={id} value={value} onChange={(e) => setValue(e.target.value.trim())} placeholder="#0f766e" className="w-32 font-mono" maxLength={7} aria-invalid={invalid || undefined} />
                {accent && <Button type="button" variant="ghost" size="sm" onClick={() => setValue('')}>{tr('branding.resetAccent')}</Button>}
              </div>
            )} />
          <FormField form={form} name="loginMessage" label={tr('branding.loginMessage')} hint={tr('branding.loginMessageHint')}>
            {(f) => <Textarea maxLength={500} {...f} />}
          </FormField>
          <FormRootError form={form} />
          <div className="flex justify-end"><SubmitButton form={form}>{tr('branding.save')}</SubmitButton></div>
        </Card>
      </Form>
    </SettingsSection>
  );
}

const noticeSchema = z.object({ text: z.string().trim().max(1000), level: z.enum(NOTICE_LEVELS), active: z.boolean() })
  .superRefine((v, ctx) => { if (v.active && !v.text) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['text'], message: 'validation.required' }); });
const noticeValues = (n: NoticeDTO) => ({ text: n.text, level: n.level, active: n.active });

function NoticeCard() {
  const tr = useTranslations('adminP7');
  const notice = useQuery({ queryKey: ['admin-notice'], queryFn: () => api.get<NoticeDTO>('/admin/notice') });
  if (notice.isError) return <ErrorState title={tr('notice.title')} description={errorMessage(notice.error)} onRetry={() => notice.refetch()} />;
  if (!notice.data) return <div className="space-y-3"><Skeleton className="h-7 w-48" /><Skeleton className="h-52 rounded-lg" /></div>;
  return <NoticeForm notice={notice.data} />;
}

function NoticeForm({ notice }: { notice: NoticeDTO }) {
  const tr = useTranslations('adminP7');
  const qc = useQueryClient();
  const form = useZodForm(noticeSchema, { defaultValues: noticeValues(notice) });
  const active = form.watch('active');
  const save = useMutation({
    mutationFn: (v: z.output<typeof noticeSchema>) => api.put<NoticeDTO>('/admin/notice', v),
    onSuccess: (n) => {
      qc.setQueryData(['admin-notice'], n);
      qc.invalidateQueries({ queryKey: NOTICE_KEY });
      form.reset(noticeValues(n));
      toast.success(n.active ? tr('notice.published') : tr('notice.saved'));
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <SettingsSection title={tr('notice.title')} description={tr('notice.subtitle')}>
      <Form form={form} onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
        <Card className="flex flex-col gap-4 p-5">
          <FormField form={form} name="text" label={tr('notice.text')}>
            {(f) => <Textarea maxLength={1000} placeholder={tr('notice.placeholder')} {...f} />}
          </FormField>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <FormField form={form} name="level" label={tr('notice.level')}>
              {(f) => <Select className="w-44" {...f}>{NOTICE_LEVELS.map((l) => <option key={l} value={l}>{tr(`notice.levels.${l}`)}</option>)}</Select>}
            </FormField>
            <label className="flex items-center gap-3 text-ui">
              <Switch checked={active} onCheckedChange={(v) => form.setValue('active', v, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })} aria-label={tr('notice.show')} />
              {tr('notice.show')}
            </label>
          </div>
          <FormRootError form={form} />
          <div className="flex justify-end"><SubmitButton form={form}>{tr('notice.save')}</SubmitButton></div>
        </Card>
      </Form>
    </SettingsSection>
  );
}
