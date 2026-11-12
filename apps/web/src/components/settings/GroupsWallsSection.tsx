'use client';
// Phase 2 — owned by the Spaces agent. Admin settings: groups and ethical walls.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Lock, Pencil, Plus, Search, ShieldAlert, Trash2, Users, X } from 'lucide-react';
import {
  WALL_RESOURCE_TYPES,
  type GroupDTO, type MemberDTO, type WallDTO, type WallPrincipalType, type WallResourceOptionDTO, type WallResourceType,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import {
  Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch, Textarea,
} from '@/components/ui';
import { SectionHeading } from './ProfileMemory';

const useGroups = () => useQuery({ queryKey: ['groups'], queryFn: () => api.get<GroupDTO[]>('/groups') });
const useWalls = () => useQuery({ queryKey: ['walls'], queryFn: () => api.get<WallDTO[]>('/walls') });
const useWorkspaceMembers = () =>
  useQuery({ queryKey: ['admin', 'members'], queryFn: () => api.get<{ members: MemberDTO[] }>('/admin/members') });

export function GroupsWallsSection() {
  return (
    <div className="flex flex-col gap-10">
      <GroupsPanel />
      <WallsPanel />
    </div>
  );
}

// ───────────────────────── Groups ─────────────────────────

function GroupsPanel() {
  const t = useTranslations('settingsL.groups');
  const tc = useTranslations('common');
  const groups = useGroups();
  const [editing, setEditing] = useState<GroupDTO | 'new' | null>(null);
  const [deleting, setDeleting] = useState<GroupDTO | null>(null);
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/groups/${id}`),
    onSuccess: () => { toast.success(t('groupDeleted')); setDeleting(null); qc.invalidateQueries({ queryKey: ['groups'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section>
      <SectionHeading
        title={t('groupsTitle')}
        description={t('groupsDescription')}
        actions={<Button size="sm" onClick={() => setEditing('new')}><Plus className="h-3.5 w-3.5" />{t('newGroup')}</Button>}
      />
      {groups.isLoading ? (
        <div className="space-y-2">{[1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
      ) : groups.isError ? (
        <p className="text-sm text-negative">{errorMessage(groups.error)}</p>
      ) : !groups.data?.length ? (
        <Card><EmptyState icon={<Users className="h-7 w-7" />} title={t('noGroupsTitle')} description={t('noGroupsDescription')} /></Card>
      ) : (
        <Card className="divide-y divide-border">
          {groups.data.map((g) => (
            <div key={g.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[14px] font-medium">
                  {g.name}
                  {g.readOnly && <Badge><Lock className="h-3 w-3" />SCIM</Badge>}
                </div>
                <div className="truncate text-[12px] text-fg-muted">
                  {t('memberCount', { count: g.members.length })}
                  {g.members.length > 0 && ` · ${g.members.slice(0, 4).map((m) => m.name).join(', ')}${g.members.length > 4 ? '…' : ''}`}
                  {g.description && ` · ${g.description}`}
                </div>
              </div>
              {!g.readOnly && (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(g)} aria-label={t('editName', { name: g.name })}><Pencil className="h-3.5 w-3.5" />{t('edit')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeleting(g)} aria-label={t('deleteName', { name: g.name })}><Trash2 className="h-3.5 w-3.5" /></Button>
                </>
              )}
            </div>
          ))}
        </Card>
      )}
      {editing && <GroupDialog group={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent title={t('deleteGroupTitle')} description={t('deleteGroupDescription', { name: deleting.name })}>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleting(null)}>{tc('cancel')}</Button>
              <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(deleting.id)}>{tc('delete')}</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function GroupDialog({ group, onClose }: { group: GroupDTO | null; onClose: () => void }) {
  const t = useTranslations('settingsL.groups');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const members = useWorkspaceMembers();
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set(group?.members.map((m) => m.id) ?? []));
  const [q, setQ] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      if (!group) return api.post<GroupDTO>('/groups', { name: name.trim(), description, userIds: [...selected] });
      await api.patch<GroupDTO>(`/groups/${group.id}`, { name: name.trim(), description });
      return api.put<GroupDTO>(`/groups/${group.id}/members`, { userIds: [...selected] });
    },
    onSuccess: () => { toast.success(group ? t('groupSaved') : t('groupCreated')); qc.invalidateQueries({ queryKey: ['groups'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const list = (members.data?.members ?? []).filter((m) => !q.trim() || `${m.name} ${m.email}`.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={group ? t('editGroup') : t('newGroup')}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label={t('name')} htmlFor="g-name"><Input id="g-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={t('groupNamePlaceholder')} /></Field>
          <Field label={t('descriptionLabel')} htmlFor="g-desc"><Input id="g-desc" value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></Field>
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-fg-muted">
              <span>{t('membersCount', { count: selected.size })}</span>
            </div>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('filterPeople')} aria-label={t('filterPeople')} className="mb-2" />
            <div className="max-h-56 overflow-y-auto rounded-md border border-border">
              {members.isLoading ? <div className="p-3"><Skeleton className="h-6" /></div> : (
                <ul className="divide-y divide-border">
                  {list.map((m) => (
                    <li key={m.userId}>
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-[13px] hover:bg-surface-2">
                        <Checkbox checked={selected.has(m.userId)} onCheckedChange={() => toggle(m.userId)} aria-label={m.name} />
                        <span className="min-w-0 flex-1 truncate">{m.name} <span className="text-fg-subtle">{m.email}</span></span>
                        <span className="text-[11px] capitalize text-fg-subtle">{m.role}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{tc('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────── Ethical walls ─────────────────────────

function WallsPanel() {
  const t = useTranslations('settingsL.groups');
  const tc = useTranslations('common');
  const walls = useWalls();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<WallDTO | 'new' | null>(null);
  const [deleting, setDeleting] = useState<WallDTO | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['walls'] });
  const toggle = useMutation({
    mutationFn: (w: WallDTO) => api.patch<WallDTO>(`/walls/${w.id}`, { active: !w.active }),
    onSuccess: (w) => { toast.success(w.active ? t('wallActivated') : t('wallDeactivated')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/walls/${id}`),
    onSuccess: () => { toast.success(t('wallDeleted')); setDeleting(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <section>
      <SectionHeading
        title={t('wallsTitle')}
        description={t('wallsDescription')}
        actions={<Button size="sm" onClick={() => setEditing('new')}><Plus className="h-3.5 w-3.5" />{t('newWall')}</Button>}
      />
      {walls.isLoading ? (
        <div className="space-y-2">{[1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-lg" />)}</div>
      ) : walls.isError ? (
        <p className="text-sm text-negative">{errorMessage(walls.error)}</p>
      ) : !walls.data?.length ? (
        <Card><EmptyState icon={<ShieldAlert className="h-7 w-7" />} title={t('noWallsTitle')} description={t('noWallsDescription')} /></Card>
      ) : (
        <div className="flex flex-col gap-3">
          {walls.data.map((w) => (
            <Card key={w.id} className="p-4">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[14px] font-medium">
                    {w.name}
                    <Badge tone={w.active ? 'negative' : 'neutral'}>{w.active ? t('active') : t('inactive')}</Badge>
                  </div>
                  {w.reason && <p className="mt-0.5 text-[12px] text-fg-muted">{w.reason}</p>}
                </div>
                <label className="flex items-center gap-2 text-[12px] text-fg-muted">
                  <Switch checked={w.active} disabled={toggle.isPending} onCheckedChange={() => toggle.mutate(w)} aria-label={w.active ? t('deactivateName', { name: w.name }) : t('activateName', { name: w.name })} />
                  {t('active')}
                </label>
                <Button size="sm" variant="ghost" onClick={() => setEditing(w)}><Pencil className="h-3.5 w-3.5" />{t('edit')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setDeleting(w)} aria-label={t('deleteName', { name: w.name })}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <div>
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('screenedResources')}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {w.resources.length ? w.resources.map((r) => <Badge key={r.resourceType + r.resourceId}>{t(`types.${r.resourceType}`)}: {r.title}</Badge>) : <span className="text-[12px] text-fg-subtle">{t('none')}</span>}
                  </div>
                </div>
                <div>
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('screenedOut')}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {w.principals.length ? w.principals.map((p) => (
                      <Badge key={p.principalType + p.principalId} tone="caution">{p.principalType === 'group' ? <Users className="h-3 w-3" /> : null}{p.name}</Badge>
                    )) : <span className="text-[12px] text-fg-subtle">{t('nobody')}</span>}
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && <WallDialog wall={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent title={t('deleteWallTitle')} description={t('deleteWallDescription', { name: deleting.name })}>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleting(null)}>{tc('cancel')}</Button>
              <Button variant="danger" loading={del.isPending} onClick={() => del.mutate(deleting.id)}>{tc('delete')}</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

interface PickedResource { resourceType: WallResourceType; resourceId: string; title: string }
interface PickedPrincipal { principalType: WallPrincipalType; principalId: string; name: string }

function WallDialog({ wall, onClose }: { wall: WallDTO | null; onClose: () => void }) {
  const t = useTranslations('settingsL.groups');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState(wall?.name ?? '');
  const [reason, setReason] = useState(wall?.reason ?? '');
  const [active, setActive] = useState(wall?.active ?? true);
  const [resources, setResources] = useState<PickedResource[]>(wall?.resources ?? []);
  const [principals, setPrincipals] = useState<PickedPrincipal[]>(wall?.principals.map((p) => ({ principalType: p.principalType, principalId: p.principalId, name: p.name })) ?? []);
  const [rType, setRType] = useState<WallResourceType>('project');
  const [rq, setRq] = useState('');
  const [pq, setPq] = useState('');
  const options = useQuery({
    queryKey: ['walls', 'resources', rType, rq],
    queryFn: () => api.get<WallResourceOptionDTO[]>(`/walls/resources?type=${rType}&q=${encodeURIComponent(rq.trim())}`),
  });
  const members = useWorkspaceMembers();
  const groups = useGroups();

  const principalOptions = useMemo(() => {
    const needle = pq.trim().toLowerCase();
    const all: PickedPrincipal[] = [
      ...(groups.data ?? []).map((g) => ({ principalType: 'group' as const, principalId: g.id, name: g.name })),
      ...(members.data?.members ?? []).map((m) => ({ principalType: 'user' as const, principalId: m.userId, name: `${m.name} (${m.email})` })),
    ];
    return all.filter((p) => !principals.some((x) => x.principalId === p.principalId && x.principalType === p.principalType))
      .filter((p) => !needle || p.name.toLowerCase().includes(needle)).slice(0, 30);
  }, [groups.data, members.data, pq, principals]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), reason, active,
        resources: resources.map(({ resourceType, resourceId }) => ({ resourceType, resourceId })),
        principals: principals.map(({ principalType, principalId }) => ({ principalType, principalId })),
      };
      return wall ? api.patch<WallDTO>(`/walls/${wall.id}`, body) : api.post<WallDTO>('/walls', body);
    },
    onSuccess: () => { toast.success(wall ? t('wallSaved') : t('wallCreated')); qc.invalidateQueries({ queryKey: ['walls'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const chip = (label: string, onRemove: () => void, key: string) => (
    <Badge key={key} className="pr-1">
      {label}
      <button type="button" onClick={onRemove} aria-label={t('removeLabel', { label })} className="rounded-full p-0.5 hover:bg-surface-3"><X className="h-3 w-3" /></button>
    </Badge>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={wall ? t('editWall') : t('newWallTitle')} className="w-[min(720px,calc(100vw-32px))]">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <div className="grid gap-4 md:grid-cols-[1fr_auto]">
            <Field label={t('name')} htmlFor="w-name"><Input id="w-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={t('wallNamePlaceholder')} /></Field>
            <label className="flex items-center gap-2 self-end pb-2 text-[13px]"><Switch checked={active} onCheckedChange={setActive} aria-label={t('active')} />{t('active')}</label>
          </div>
          <Field label={t('reason')} htmlFor="w-reason"><Textarea id="w-reason" value={reason} maxLength={4000} onChange={(e) => setReason(e.target.value)} placeholder={t('reasonPlaceholder')} className="min-h-14" /></Field>

          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-muted">{t('screenedResourcesCount', { count: resources.length })}</div>
            <div className="mb-2 flex min-h-6 flex-wrap gap-1.5">
              {resources.map((r) => chip(`${t(`types.${r.resourceType}`)}: ${r.title}`, () => setResources((l) => l.filter((x) => !(x.resourceId === r.resourceId && x.resourceType === r.resourceType))), r.resourceType + r.resourceId))}
            </div>
            <div className="flex gap-2">
              <Select value={rType} onChange={(e) => setRType(e.target.value as WallResourceType)} aria-label={t('resourceType')} className="w-36">
                {WALL_RESOURCE_TYPES.map((rt) => <option key={rt} value={rt}>{t(`typesPlural.${rt}`)}</option>)}
              </Select>
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
                <Input value={rq} onChange={(e) => setRq(e.target.value)} placeholder={t('searchByTitle')} className="pl-8" aria-label={t('searchResources')} />
              </div>
            </div>
            <ul className="mt-2 max-h-36 overflow-y-auto rounded-md border border-border">
              {(options.data ?? []).filter((o) => !resources.some((r) => r.resourceId === o.resourceId && r.resourceType === o.resourceType)).map((o) => (
                <li key={o.resourceId}>
                  <button type="button" onClick={() => setResources((l) => [...l, { resourceType: o.resourceType, resourceId: o.resourceId, title: o.title }])}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none">
                    <Plus className="h-3.5 w-3.5 text-fg-subtle" /><span className="min-w-0 flex-1 truncate">{o.title || t('untitled')}</span>
                    <span className="text-[11px] text-fg-subtle">{o.ownerName}</span>
                  </button>
                </li>
              ))}
              {options.data?.length === 0 && <li className="px-3 py-2 text-[12px] text-fg-subtle">{t('noMatches')}</li>}
            </ul>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-muted">{t('screenedOutCount', { count: principals.length })}</div>
            <div className="mb-2 flex min-h-6 flex-wrap gap-1.5">
              {principals.map((p) => chip(p.name, () => setPrincipals((l) => l.filter((x) => !(x.principalId === p.principalId && x.principalType === p.principalType))), p.principalType + p.principalId))}
            </div>
            <Input value={pq} onChange={(e) => setPq(e.target.value)} placeholder={t('searchPrincipals')} aria-label={t('searchPrincipals')} />
            <ul className="mt-2 max-h-36 overflow-y-auto rounded-md border border-border">
              {principalOptions.map((p) => (
                <li key={p.principalType + p.principalId}>
                  <button type="button" onClick={() => setPrincipals((l) => [...l, p])}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none">
                    {p.principalType === 'group' ? <Users className="h-3.5 w-3.5 text-fg-subtle" /> : <Plus className="h-3.5 w-3.5 text-fg-subtle" />}
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <span className="text-[11px] text-fg-subtle">{p.principalType === 'group' ? t('group') : t('user')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{t('saveWall')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
