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
import { Badge, Button, Card, Checkbox, ErrorState, Field, Input, Select, SettingsCard, SettingsSection, Skeleton, Switch, Textarea, buttonVariants } from '@/components/ui';
import { api } from '@/lib/api';
import { FEATURES_QUERY_KEY } from '@/lib/features';
import { errorMessage } from '@/lib/hooks';
import { BRANDING_KEY, NOTICE_KEY } from '@/components/shell/WorkspaceExperience';

// ───────────────────────── Features ─────────────────────────

interface Draft { enabled: boolean; scope: FeatureScope; groupIds: string[] }

export function FeaturesSection() {
  const tr = useTranslations('adminP7');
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
          <SettingsCard>
            {(features.data ?? []).map((f) => {
              const d = draft[f.key];
              if (!d) return null;
              return (
                <div key={f.key} className="flex flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {f.label}
                        {!f.customized && <Badge variant="outline">{tr('features.default')}</Badge>}
                      </div>
                      <p className="mt-0.5 text-ui text-fg-muted">{f.description}</p>
                    </div>
                    <Switch checked={d.enabled} onCheckedChange={(v) => patch(f.key, { enabled: v })} aria-label={tr('features.toggle', { name: f.label })} />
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

function BrandingCard() {
  const tr = useTranslations('adminP7');
  const qc = useQueryClient();
  const branding = useQuery({ queryKey: BRANDING_KEY, queryFn: () => api.get<BrandingDTO>('/branding') });
  const [name, setName] = React.useState('');
  const [accent, setAccent] = React.useState('');
  const [message, setMessage] = React.useState('');
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!branding.data) return;
    setName(branding.data.displayName); setAccent(branding.data.accentColor); setMessage(branding.data.loginMessage);
  }, [branding.data]);

  const done = (b: BrandingDTO, msg: string) => { qc.setQueryData(BRANDING_KEY, b); toast.success(msg); };
  const accentValid = accent === '' || ACCENT_COLOR_RE.test(accent);
  const save = useMutation({
    mutationFn: () => api.put<BrandingDTO>('/admin/branding', { displayName: name.trim(), accentColor: accent.trim(), loginMessage: message.trim() }),
    onSuccess: (b) => done(b, tr('branding.saved')),
    onError: (e) => toast.error(errorMessage(e)),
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
      <Card className="flex flex-col gap-5 p-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-14 w-28 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-2">
            {branding.data?.logoUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={branding.data.logoUrl} alt={tr('branding.logoAlt')} className="max-h-12 max-w-full object-contain" />
              : <span className="text-2xs text-fg-subtle">{tr('branding.noLogo')}</span>}
          </div>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={onFile} aria-label={tr('branding.upload')} />
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} loading={upload.isPending}><ImagePlus className="h-4 w-4" />{tr('branding.upload')}</Button>
          {branding.data?.hasLogo && (
            <Button variant="ghost" size="sm" onClick={() => removeLogo.mutate()} loading={removeLogo.isPending}><Trash2 className="h-4 w-4" />{tr('branding.removeLogo')}</Button>
          )}
          <p className="w-full text-xs text-fg-subtle">{tr('branding.logoHint', { kb: Math.round(LOGO_MAX_BYTES / 1024) })}</p>
        </div>
        <Field label={tr('branding.displayName')} htmlFor="br-name" hint={tr('branding.displayNameHint')}>
          <Input id="br-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Edura" />
        </Field>
        <Field label={tr('branding.accent')} htmlFor="br-accent" hint={accentValid ? tr('branding.accentHint') : tr('branding.accentInvalid')}>
          <div className="flex items-center gap-3">
            <input
              type="color" aria-label={tr('branding.accentPicker')} value={ACCENT_COLOR_RE.test(accent) ? accent : '#0f766e'}
              onChange={(e) => setAccent(e.target.value)} className="h-8 w-12 cursor-pointer rounded-md border border-border bg-surface p-1"
            />
            <Input id="br-accent" value={accent} onChange={(e) => setAccent(e.target.value.trim())} placeholder="#0f766e" className="w-32 font-mono" maxLength={7} aria-invalid={!accentValid} />
            {accent && <Button variant="ghost" size="sm" onClick={() => setAccent('')}>{tr('branding.resetAccent')}</Button>}
          </div>
        </Field>
        <Field label={tr('branding.loginMessage')} htmlFor="br-login" hint={tr('branding.loginMessageHint')}>
          <Textarea id="br-login" value={message} maxLength={500} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <div className="flex justify-end">
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!accentValid}>{tr('branding.save')}</Button>
        </div>
      </Card>
    </SettingsSection>
  );
}

function NoticeCard() {
  const tr = useTranslations('adminP7');
  const qc = useQueryClient();
  const notice = useQuery({ queryKey: ['admin-notice'], queryFn: () => api.get<NoticeDTO>('/admin/notice') });
  const [text, setText] = React.useState('');
  const [level, setLevel] = React.useState<NoticeLevel>('info');
  const [active, setActive] = React.useState(false);

  React.useEffect(() => {
    if (!notice.data) return;
    setText(notice.data.text); setLevel(notice.data.level); setActive(notice.data.active);
  }, [notice.data]);

  const save = useMutation({
    mutationFn: () => api.put<NoticeDTO>('/admin/notice', { text: text.trim(), level, active }),
    onSuccess: (n) => {
      qc.setQueryData(['admin-notice'], n);
      qc.invalidateQueries({ queryKey: NOTICE_KEY });
      toast.success(active ? tr('notice.published') : tr('notice.saved'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <SettingsSection title={tr('notice.title')} description={tr('notice.subtitle')}>
      <Card className="flex flex-col gap-4 p-5">
        <Field label={tr('notice.text')} htmlFor="nt-text">
          <Textarea id="nt-text" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={tr('notice.placeholder')} />
        </Field>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <Field label={tr('notice.level')} htmlFor="nt-level">
            <Select id="nt-level" value={level} onChange={(e) => setLevel(e.target.value as NoticeLevel)} className="w-44">
              {NOTICE_LEVELS.map((l) => <option key={l} value={l}>{tr(`notice.levels.${l}`)}</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-3 text-ui">
            <Switch checked={active} onCheckedChange={setActive} aria-label={tr('notice.show')} />
            {tr('notice.show')}
          </label>
        </div>
        <div className="flex justify-end">
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={active && !text.trim()}>{tr('notice.save')}</Button>
        </div>
      </Card>
    </SettingsSection>
  );
}
