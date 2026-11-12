'use client';
// Phase 8 — P: the one share picker used by every resource (threads, projects, grids, workflows, matters, contracts,
// chronologies, documents, custom agents, playbooks). Share with a person, a group, or everyone in the workspace.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, Search, Trash2, User, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ShareEntryDTO, ShareListDTO, SharePrincipalKind, SharePrincipalOptionDTO, ShareableResourceType } from '@edura/shared';
import { z } from 'zod';
import { Badge, Button, Dialog, DialogContent, Input, SegmentedControl, Select, Skeleton } from '@/components/ui';
import { Form, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

const ICON: Record<SharePrincipalKind, typeof User> = { user: User, group: Users, workspace: Building2 };

/** The invite form: the search text (or a typed email) and the access level. The picked person or group is checked on submit. */
const inviteSchema = z.object({ q: z.string().trim().max(320), access: z.string().min(1) });

export const shareKeys = {
  list: (type: ShareableResourceType, id: string) => ['sharing-p8', type, id] as const,
  principals: (q: string, type: ShareableResourceType) => ['sharing-p8', 'principals', type, q] as const,
};

function useDebounced<T>(value: T, ms = 200): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Inline share manager: current access list plus the add form. */
export function SharePanel({ resourceType, resourceId, onChanged }: {
  resourceType: ShareableResourceType; resourceId: string; onChanged?: () => void;
}) {
  const t = useTranslations('sharingP8');
  const qc = useQueryClient();
  const list = useQuery({ queryKey: shareKeys.list(resourceType, resourceId), queryFn: () => api.get<ShareListDTO>(`/sharing/${resourceType}/${resourceId}`) });
  const tv = useTranslations('validation');
  const [kind, setKind] = useState<SharePrincipalKind>('user');
  const [picked, setPicked] = useState<SharePrincipalOptionDTO | null>(null);
  const choices = list.data?.choices ?? ['view', 'edit'];
  const form = useZodForm(inviteSchema, { defaultValues: { q: '', access: choices[0] ?? 'view' } });
  const [q, access] = form.watch(['q', 'access']);
  const setQ = (v: string) => form.setValue('q', v, { shouldDirty: true });
  useEffect(() => { if (!choices.includes(access)) form.setValue('access', choices[0] ?? 'view'); }, [choices, access, form]);
  const needle = useDebounced(q.trim());
  const principals = useQuery({
    queryKey: shareKeys.principals(needle, resourceType),
    queryFn: () => api.get<SharePrincipalOptionDTO[]>(`/sharing/principals?type=${resourceType}&q=${encodeURIComponent(needle)}`),
    enabled: kind !== 'workspace' && list.isSuccess,
  });
  const options = useMemo(() => (principals.data ?? []).filter((p) => p.principalType === kind), [principals.data, kind]);
  const typedEmail = kind === 'user' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q.trim()) ? q.trim() : null;
  const isAgent = resourceType === 'custom_agent';

  const done = (data: ShareListDTO, msg: string) => {
    qc.setQueryData(shareKeys.list(resourceType, resourceId), data);
    toast.success(msg);
    onChanged?.();
  };
  const grant = useMutation({
    mutationFn: (_v: z.output<typeof inviteSchema>) => api.post<ShareListDTO>(`/sharing/${resourceType}/${resourceId}`, {
      principalType: kind,
      ...(kind === 'workspace' ? {} : picked ? { principalId: picked.principalId } : { email: typedEmail }),
      ...(isAgent ? { level: access } : { permission: access }),
    }),
    onSuccess: (data) => { done(data, t('shared')); setPicked(null); form.reset({ q: '', access: form.getValues('access') }); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const change = useMutation({
    mutationFn: (v: { e: ShareEntryDTO; access: string }) => api.post<ShareListDTO>(`/sharing/${resourceType}/${resourceId}`, {
      principalType: v.e.principalType, ...(v.e.principalType === 'workspace' ? {} : { principalId: v.e.principalId }),
      ...(isAgent ? { level: v.access } : { permission: v.access }),
    }),
    onSuccess: (data) => done(data, t('updated')),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (e: ShareEntryDTO) => api.del<ShareListDTO>(`/sharing/${resourceType}/${resourceId}/${e.principalType}/${e.principalId}`),
    onSuccess: (data) => done(data, t('removed')),
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (list.isLoading) return <div className="space-y-2"><Skeleton className="h-9" /><Skeleton className="h-9" /></div>;
  if (list.isError) return <p className="text-ui text-fg-muted">{errorMessage(list.error)}</p>;
  if (!list.data!.sharingEnabled) return <p className="text-sm text-fg-muted">{t('disabled')}</p>;
  const entries = list.data!.entries;
  const hasWorkspace = entries.some((e) => e.principalType === 'workspace');
  const accessLabel = (a: string) => t(`access.${a}` as 'access.view');

  return (
    <div className="flex flex-col gap-4">
      <Form
        form={form}
        className="flex flex-col gap-3"
        onSubmit={(v) => {
          if (kind !== 'workspace' && !picked && !typedEmail) {
            form.setError('q', { message: kind === 'user' && v.q ? tv('email') : tv('choose') }, { shouldFocus: true });
            return;
          }
          grant.mutate(v);
        }}
      >
        <SegmentedControl
          value={kind}
          onValueChange={(k) => { setKind(k as typeof kind); setPicked(null); setQ(''); }}
          aria-label={t('shareWith')}
          size="sm"
          className="w-fit"
          options={(['user', 'group', 'workspace'] as const).map((k) => { const Icon = ICON[k]; return { value: k, label: t(`kind.${k}`), icon: <Icon /> }; })}
        />
        {kind !== 'workspace' ? (
          <div className="flex flex-col gap-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
              <Input value={picked ? picked.name : q} onChange={(e) => { setPicked(null); setQ(e.target.value); form.clearErrors('q'); }}
                placeholder={kind === 'user' ? t('searchPeople') : t('searchGroups')} className="pl-8" aria-label={kind === 'user' ? t('searchPeople') : t('searchGroups')}
                name="q" ref={(el) => form.register('q').ref(el)}
                aria-invalid={form.formState.errors.q ? true : undefined} aria-describedby={form.formState.errors.q ? 'share-q-error' : undefined} />
            </div>
            {form.formState.errors.q && <p id="share-q-error" role="alert" className="text-xs text-negative">{form.formState.errors.q.message}</p>}
            {!picked && (
              <ul className="max-h-40 overflow-y-auto rounded-md border border-border" role="listbox" aria-label={t('results')}>
                {options.length === 0 ? (
                  <li className="px-3 py-2 text-xs text-fg-subtle">{principals.isLoading ? t('searching') : kind === 'group' ? t('noGroups') : typedEmail ? t('useEmail', { email: typedEmail }) : t('noPeople')}</li>
                ) : options.map((o) => (
                  <li key={o.principalId}>
                    <button type="button" role="option" aria-selected={false} onClick={() => { setPicked(o); form.clearErrors('q'); }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-ui hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none">
                      <span className="truncate">{o.name}</span><span className="truncate text-2xs text-fg-subtle">{o.detail}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <p className="text-xs text-fg-muted">{hasWorkspace ? t('workspaceAlready') : t('workspaceHint')}</p>
        )}
        <FormRootError form={form} />
        <div className="flex items-center justify-end gap-2">
          <Select {...form.register('access')} aria-label={t('accessLabel')} className="w-40 min-w-0">
            {choices.map((c) => <option key={c} value={c}>{accessLabel(c)}</option>)}
          </Select>
          <SubmitButton form={form} loading={grant.isPending} disabled={kind === 'workspace' && hasWorkspace}>{t('share')}</SubmitButton>
        </div>
      </Form>

      <div>
        <h3 className="mb-1.5 text-xs font-medium text-fg-muted">{t('whoHasAccess')}</h3>
        {entries.length === 0 ? (
          <p className="text-xs text-fg-subtle">{t('none')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {entries.map((e) => {
              const Icon = ICON[e.principalType];
              const current = isAgent ? e.level ?? 'run' : e.permission;
              return (
                <li key={`${e.principalType}:${e.principalId}`} className="flex items-center gap-3 px-3 py-2 text-ui">
                  <Icon className="h-4 w-4 shrink-0 text-fg-subtle" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{e.name}</span>
                    <span className="block truncate text-2xs text-fg-subtle">{e.detail}</span>
                  </span>
                  {e.principalType !== 'user' && <Badge variant="outline">{t(`kind.${e.principalType}`)}</Badge>}
                  <Select value={current} aria-label={t('changeAccess', { name: e.name })} className="w-32"
                    disabled={change.isPending} onChange={(ev) => change.mutate({ e, access: ev.target.value })}>
                    {choices.map((c) => <option key={c} value={c}>{accessLabel(c)}</option>)}
                  </Select>
                  <Button type="button" size="icon" variant="ghost" aria-label={t('remove', { name: e.name })}
                    disabled={revoke.isPending} onClick={() => revoke.mutate(e)}><Trash2 className="h-3.5 w-3.5" /></Button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-2 text-2xs text-fg-subtle">{t('wallsNote')}</p>
      </div>
    </div>
  );
}

/** Dialog wrapper around SharePanel. */
export function ShareDialogP8({ resourceType, resourceId, title, open, onOpenChange, onChanged, note }: {
  resourceType: ShareableResourceType; resourceId: string; title: string; open: boolean;
  onOpenChange(open: boolean): void; onChanged?: () => void; note?: React.ReactNode;
}) {
  const t = useTranslations('sharingP8');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title', { type: t(`types.${resourceType}`) })} description={title ? `"${title}"` : undefined} className="w-[min(560px,calc(100vw-32px))]">
        {note}
        {open && <SharePanel resourceType={resourceType} resourceId={resourceId} onChanged={onChanged} />}
      </DialogContent>
    </Dialog>
  );
}

/** A "Share" button that opens the dialog. */
export function ShareButtonP8({ resourceType, resourceId, title, onChanged, variant = 'secondary', label }: {
  resourceType: ShareableResourceType; resourceId: string; title: string; onChanged?: () => void;
  variant?: 'secondary' | 'ghost' | 'outline'; label?: string;
}) {
  const t = useTranslations('sharingP8');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant={variant} onClick={() => setOpen(true)}><Users className="h-4 w-4" />{label ?? t('share')}</Button>
      <ShareDialogP8 resourceType={resourceType} resourceId={resourceId} title={title} open={open} onOpenChange={setOpen} onChanged={onChanged} />
    </>
  );
}
