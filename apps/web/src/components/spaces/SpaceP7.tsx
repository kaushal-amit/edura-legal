'use client';
// Phase 7 — G5/G6/G7: space templates, organisation access levels and the view-as-guest preview.
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, LayoutTemplate, Lock, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  SPACE_ORG_LEVELS, type SpaceDetailDTO, type SpaceOrgAccessDTO, type SpaceOrgLevel, type SpacePlaceholderDTO, type SpacePreviewDTO,
  type SpaceTemplateDTO,
} from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

// ───────────────────────── Templates ─────────────────────────

/** "New from template": pick a template, name the space, create it. */
export function SpaceTemplatesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const tr = useTranslations('adminP7.templates');
  const tsp = useTranslations('spaces');
  const router = useRouter();
  const qc = useQueryClient();
  const templates = useQuery({ queryKey: ['space-templates'], queryFn: () => api.get<SpaceTemplateDTO[]>('/space-templates'), enabled: open });
  const [picked, setPicked] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [counterparty, setCounterparty] = React.useState('');
  const tpl = templates.data?.find((t) => t.id === picked) ?? null;

  const create = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/space-templates/${picked}/create`, { name: name.trim(), counterpartyName: counterparty.trim() || undefined }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['spaces'] });
      toast.success(tr('created'));
      onOpenChange(false);
      router.push(`/spaces/${s.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/space-templates/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['space-templates'] }); setPicked(null); toast.success(tr('deleted')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tr('fromTemplate')} description={tr('fromTemplateHint')}>
        {templates.isLoading ? <Skeleton className="h-24 rounded-lg" /> : (templates.data ?? []).length === 0 ? (
          <EmptyState icon={<LayoutTemplate className="h-8 w-8" />} title={tr('none')} description={tr('noneHint')} />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex max-h-56 flex-col gap-1.5 overflow-auto" role="listbox" aria-label={tr('fromTemplate')}>
              {(templates.data ?? []).map((t) => (
                <button
                  key={t.id} type="button" role="option" aria-selected={picked === t.id}
                  onClick={() => { setPicked(t.id); setName(t.name); setCounterparty(t.counterpartyName); }}
                  className={`rounded-md border px-3 py-2 text-left text-ui ${picked === t.id ? 'border-accent bg-accent-soft' : 'border-border hover:bg-surface-2'}`}
                >
                  <span className="block font-medium">{t.name}</span>
                  <span className="text-fg-muted">{tr('summary', { resources: t.placeholders.length, members: t.members.length })}</span>
                </button>
              ))}
            </div>
            {tpl && (
              <form method="post" className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
                {tpl.description && <p className="text-ui text-fg-muted">{tpl.description}</p>}
                {tpl.placeholders.length > 0 && (
                  <ul className="list-disc pl-5 text-ui text-fg-muted">
                    {tpl.placeholders.map((p, i) => <li key={i}>{p.label} <span className="text-fg-subtle">({tsp(`resourceType.${p.resourceType}`)}, {p.permission === 'edit' ? tsp('tabs.canEdit') : tsp('tabs.canView')})</span></li>)}
                  </ul>
                )}
                <Field label={tr('spaceName')} htmlFor="tpl-name"><Input id="tpl-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
                <Field label={tr('counterparty')} htmlFor="tpl-cp"><Input id="tpl-cp" value={counterparty} maxLength={200} onChange={(e) => setCounterparty(e.target.value)} /></Field>
                <div className="flex justify-between gap-2">
                  {tpl.canDelete ? <Button type="button" variant="ghost" onClick={() => remove.mutate(tpl.id)} loading={remove.isPending}><Trash2 className="h-4 w-4" />{tr('delete')}</Button> : <span />}
                  <Button type="submit" loading={create.isPending} disabled={!name.trim()}>{tr('create')}</Button>
                </div>
              </form>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function SaveTemplateDialog({ space, onClose }: { space: SpaceDetailDTO; onClose: () => void }) {
  const tr = useTranslations('adminP7.templates');
  const qc = useQueryClient();
  const [name, setName] = React.useState(space.name);
  const [description, setDescription] = React.useState(space.description);
  const save = useMutation({
    mutationFn: () => api.post<SpaceTemplateDTO>('/space-templates', { name: name.trim(), description, fromSpaceId: space.id }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['space-templates'] }); toast.success(tr('saved')); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tr('saveAs')} description={tr('saveAsHint')}>
        <form method="post" className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label={tr('templateName')} htmlFor="st-name"><Input id="st-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={tr('description')} htmlFor="st-desc"><Textarea id="st-desc" value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tr('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{tr('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Checklist of the resources a template expects. Shown on spaces created from a template. */
export function PlaceholdersCard({ spaceId, onShare }: { spaceId: string; onShare?: () => void }) {
  const tr = useTranslations('adminP7.templates');
  const tsp = useTranslations('spaces');
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['space', spaceId, 'placeholders'], queryFn: () => api.get<SpacePlaceholderDTO[]>(`/spaces/${spaceId}/placeholders`) });
  const items = list.data ?? [];
  const detail = qc.getQueryData<SpaceDetailDTO>(['space', spaceId]);
  const fill = useMutation({
    mutationFn: (v: { pid: string; resourceId: string }) => api.post<SpacePlaceholderDTO[]>(`/spaces/${spaceId}/placeholders/${v.pid}/fill`, { resourceId: v.resourceId }),
    onSuccess: (data) => qc.setQueryData(['space', spaceId, 'placeholders'], data),
    onError: (e) => toast.error(errorMessage(e)),
  });
  // A placeholder is open until a resource of its type is shared into the space; offer the ones already shared.
  const shared = (detail?.resources ?? []).filter((r) => r.status === 'approved' || r.status === 'pending');
  if (items.length === 0) return null;
  return (
    <Card className="mb-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{tr('checklist')}</h3>
        {onShare && <Button size="sm" variant="secondary" onClick={onShare}><Plus className="h-3.5 w-3.5" />{tr('shareResource')}</Button>}
      </div>
      <ul className="mt-3 flex flex-col gap-2">
        {items.map((p) => {
          const options = shared.filter((r) => r.resourceType === p.resourceType);
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 text-ui">
              <span><span className="font-medium">{p.label}</span> <span className="text-fg-subtle">({tsp(`resourceType.${p.resourceType}`)}, {p.permission === 'edit' ? tsp('tabs.canEdit') : tsp('tabs.canView')})</span></span>
              {p.filledResourceId ? <Badge tone="positive">{tr('filled')}</Badge> : options.length > 0 ? (
                <Select aria-label={tr('pick', { label: p.label })} defaultValue="" className="w-52" onChange={(e) => e.target.value && fill.mutate({ pid: p.id, resourceId: e.target.value })}>
                  <option value="">{tr('chooseShared')}</option>
                  {options.map((r) => <option key={r.id} value={r.resourceId}>{r.title}</option>)}
                </Select>
              ) : <Badge tone="caution">{tr('open')}</Badge>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// ───────────────────────── Organisation access + preview ─────────────────────────

const LEVEL_KEYS: Record<SpaceOrgLevel, string> = { view: 'view', run: 'run', edit: 'edit' };

/** Host-only tab: organisation levels for guests, and the view-as-guest preview. */
export function SpaceAccessTab({ space }: { space: SpaceDetailDTO }) {
  const tr = useTranslations('adminP7.access');
  const qc = useQueryClient();
  const key = ['space', space.id, 'org-access'];
  const orgs = useQuery({ queryKey: key, queryFn: () => api.get<SpaceOrgAccessDTO>(`/spaces/${space.id}/org-access`) });
  const [newOrg, setNewOrg] = React.useState('');
  const [previewAs, setPreviewAs] = React.useState<{ userId?: string; organisation?: string } | null>(null);

  const set = useMutation({
    mutationFn: (v: { organisation: string; level: SpaceOrgLevel | null }) => api.put<SpaceOrgAccessDTO>(`/spaces/${space.id}/org-access`, v),
    onSuccess: (data) => { qc.setQueryData(key, data); qc.invalidateQueries({ queryKey: ['space', space.id, 'preview'] }); toast.success(tr('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const guests = space.members.filter((m) => m.role === 'guest');

  return (
    <div className="flex flex-col gap-8">
      <section>
        <h2 className="font-display text-lg">{tr('title')}</h2>
        <p className="mt-1 max-w-2xl text-ui text-fg-muted">{tr('subtitle')}</p>
        <Card className="mt-4 divide-y divide-border">
          {orgs.isLoading ? <Skeleton className="h-16" /> : (orgs.data?.organisations ?? []).length === 0 ? (
            <p className="p-4 text-ui text-fg-muted">{tr('none')}</p>
          ) : (orgs.data?.organisations ?? []).map((o) => (
            <div key={o.organisation} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <div className="text-sm font-medium">{o.organisation}</div>
                <div className="text-xs text-fg-subtle">{tr('counts', { guests: o.guests, pending: o.pending })}</div>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  aria-label={tr('levelFor', { org: o.organisation })} value={o.level ?? ''} className="w-56"
                  onChange={(e) => set.mutate({ organisation: o.organisation, level: (e.target.value || null) as SpaceOrgLevel | null })}
                >
                  <option value="">{tr('noCap')}</option>
                  {SPACE_ORG_LEVELS.map((l) => <option key={l} value={l}>{tr(`levels.${LEVEL_KEYS[l]}`)}</option>)}
                </Select>
                <Button variant="ghost" size="sm" onClick={() => setPreviewAs({ organisation: o.organisation })}><Eye className="h-4 w-4" />{tr('preview')}</Button>
              </div>
            </div>
          ))}
        </Card>
        <form method="post"
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => { e.preventDefault(); const d = newOrg.trim().toLowerCase(); if (d) { set.mutate({ organisation: d, level: 'view' }); setNewOrg(''); } }}
        >
          <Input value={newOrg} onChange={(e) => setNewOrg(e.target.value)} placeholder="client.com" className="w-60" aria-label={tr('addOrg')} />
          <Button type="submit" variant="secondary" size="sm" disabled={!newOrg.trim()}><Plus className="h-3.5 w-3.5" />{tr('addOrg')}</Button>
        </form>
        <p className="mt-2 text-xs text-fg-subtle">{tr('levelHelp')}</p>
      </section>

      <section>
        <h2 className="font-display text-lg">{tr('previewTitle')}</h2>
        <p className="mt-1 max-w-2xl text-ui text-fg-muted">{tr('previewSubtitle')}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {guests.length === 0 && <p className="text-ui text-fg-muted">{tr('noGuests')}</p>}
          {guests.map((g) => (
            <Button key={g.userId} variant={previewAs?.userId === g.userId ? 'primary' : 'outline'} size="sm" onClick={() => setPreviewAs({ userId: g.userId })}>
              <Eye className="h-3.5 w-3.5" />{g.name}
            </Button>
          ))}
        </div>
        {previewAs && <PreviewPanel spaceId={space.id} target={previewAs} onClose={() => setPreviewAs(null)} />}
      </section>
    </div>
  );
}

function PreviewPanel({ spaceId, target, onClose }: { spaceId: string; target: { userId?: string; organisation?: string }; onClose: () => void }) {
  const tr = useTranslations('adminP7.access');
  const tsp = useTranslations('spaces');
  const qs = target.userId ? `userId=${target.userId}` : `organisation=${encodeURIComponent(target.organisation ?? '')}`;
  const preview = useQuery({ queryKey: ['space', spaceId, 'preview', qs], queryFn: () => api.get<SpacePreviewDTO>(`/spaces/${spaceId}/preview?${qs}`), retry: false });
  const p = preview.data;
  return (
    <div className="mt-4 rounded-lg border border-dashed border-border-strong p-4" role="region" aria-label={tr('previewTitle')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-ui font-medium"><Lock className="h-3.5 w-3.5" />{tr('readOnly')}{p && <span className="text-fg-muted">{tr('viewingAs', { name: p.as.name })}</span>}</div>
        <Button variant="ghost" size="sm" onClick={onClose}>{tr('closePreview')}</Button>
      </div>
      {preview.isLoading ? <Skeleton className="mt-3 h-24" /> : preview.isError ? (
        <p role="alert" className="mt-3 text-sm text-negative">{errorMessage(preview.error)}</p>
      ) : p && (
        <div className="mt-3 flex flex-col gap-3">
          <div>
            <div className="font-display text-base">{p.space.name}</div>
            {p.space.counterpartyName && <div className="text-xs text-fg-muted">{tr('with', { name: p.space.counterpartyName })}</div>}
            <div className="mt-1 flex flex-wrap gap-1.5">
              <Badge tone={p.orgLevel ? 'accent' : 'neutral'}>{p.orgLevel ? tr(`levels.${p.orgLevel}`) : tr('noCap')}</Badge>
              <Badge>{tr('members', { count: p.members.length })}</Badge>
              {p.hiddenCount > 0 && <Badge>{tr('hidden', { count: p.hiddenCount })}</Badge>}
            </div>
          </div>
          {p.resources.length === 0 ? <p className="text-ui text-fg-muted">{tr('nothingVisible')}</p> : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {p.resources.map((r) => (
                <li key={`${r.resourceType}:${r.resourceId}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-ui">
                  <span className="min-w-0"><span className="font-medium">{r.title}</span> <span className="text-fg-subtle">{tsp(`resourceType.${r.resourceType}`)}</span></span>
                  <span className="flex items-center gap-1.5">
                    <Badge tone={r.permission === 'edit' ? 'accent' : 'neutral'}>{r.permission === 'edit' ? tr('canEdit') : tr('canView')}</Badge>
                    {r.status === 'pending' ? <Badge tone="caution">{tr('pendingApproval')}</Badge> : !r.openable ? <Badge>{tr('notOpenable')}</Badge> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
