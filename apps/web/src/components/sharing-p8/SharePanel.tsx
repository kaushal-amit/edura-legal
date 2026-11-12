'use client';
// Phase 8 — P: the one share picker used by every resource (threads, projects, grids, workflows, matters, contracts,
// chronologies, documents, custom agents, playbooks). Share with a person, a group, or everyone in the workspace.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, Search, Trash2, User, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ShareEntryDTO, ShareListDTO, SharePrincipalKind, SharePrincipalOptionDTO, ShareableResourceType } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Input, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

const ICON: Record<SharePrincipalKind, typeof User> = { user: User, group: Users, workspace: Building2 };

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
  const [kind, setKind] = useState<SharePrincipalKind>('user');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<SharePrincipalOptionDTO | null>(null);
  const choices = list.data?.choices ?? ['view', 'edit'];
  const [access, setAccess] = useState<string>(choices[0] ?? 'view');
  useEffect(() => { if (!choices.includes(access)) setAccess(choices[0] ?? 'view'); }, [choices, access]);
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
    mutationFn: () => api.post<ShareListDTO>(`/sharing/${resourceType}/${resourceId}`, {
      principalType: kind,
      ...(kind === 'workspace' ? {} : picked ? { principalId: picked.principalId } : { email: typedEmail }),
      ...(isAgent ? { level: access } : { permission: access }),
    }),
    onSuccess: (data) => { done(data, t('shared')); setPicked(null); setQ(''); },
    onError: (e) => toast.error(errorMessage(e)),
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
  if (list.isError) return <p className="text-sm text-fg-muted">{errorMessage(list.error)}</p>;
  if (!list.data!.sharingEnabled) return <p className="text-sm text-fg-muted">{t('disabled')}</p>;
  const entries = list.data!.entries;
  const hasWorkspace = entries.some((e) => e.principalType === 'workspace');
  const canSubmit = kind === 'workspace' ? !hasWorkspace : !!picked || !!typedEmail;
  const accessLabel = (a: string) => t(`access.${a}` as 'access.view');

  return (
    <div className="flex flex-col gap-4">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (canSubmit) grant.mutate(); }}>
        <div role="radiogroup" aria-label={t('shareWith')} className="inline-flex w-fit rounded-md border border-border p-0.5">
          {(['user', 'group', 'workspace'] as const).map((k) => {
            const Icon = ICON[k];
            return (
              <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); setPicked(null); setQ(''); }}
                className={cn('inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg',
                  kind === k && 'bg-surface-2 text-fg')}>
                <Icon className="h-3.5 w-3.5" />{t(`kind.${k}`)}
              </button>
            );
          })}
        </div>
        {kind !== 'workspace' ? (
          <div className="flex flex-col gap-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
              <Input value={picked ? picked.name : q} onChange={(e) => { setPicked(null); setQ(e.target.value); }}
                placeholder={kind === 'user' ? t('searchPeople') : t('searchGroups')} className="pl-8" aria-label={kind === 'user' ? t('searchPeople') : t('searchGroups')} />
            </div>
            {!picked && (
              <ul className="max-h-40 overflow-y-auto rounded-md border border-border" role="listbox" aria-label={t('results')}>
                {options.length === 0 ? (
                  <li className="px-3 py-2 text-xs text-fg-subtle">{principals.isLoading ? t('searching') : kind === 'group' ? t('noGroups') : typedEmail ? t('useEmail', { email: typedEmail }) : t('noPeople')}</li>
                ) : options.map((o) => (
                  <li key={o.principalId}>
                    <button type="button" role="option" aria-selected={false} onClick={() => setPicked(o)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none">
                      <span className="truncate">{o.name}</span><span className="truncate text-[11px] text-fg-subtle">{o.detail}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <p className="text-xs text-fg-muted">{hasWorkspace ? t('workspaceAlready') : t('workspaceHint')}</p>
        )}
        <div className="flex items-center justify-end gap-2">
          <Select value={access} onChange={(e) => setAccess(e.target.value)} aria-label={t('accessLabel')} className="w-40">
            {choices.map((c) => <option key={c} value={c}>{accessLabel(c)}</option>)}
          </Select>
          <Button type="submit" loading={grant.isPending} disabled={!canSubmit}>{t('share')}</Button>
        </div>
      </form>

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
                <li key={`${e.principalType}:${e.principalId}`} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                  <Icon className="h-4 w-4 shrink-0 text-fg-subtle" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{e.name}</span>
                    <span className="block truncate text-[11px] text-fg-subtle">{e.detail}</span>
                  </span>
                  {e.principalType !== 'user' && <Badge>{t(`kind.${e.principalType}`)}</Badge>}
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
        <p className="mt-2 text-[11px] text-fg-subtle">{t('wallsNote')}</p>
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
