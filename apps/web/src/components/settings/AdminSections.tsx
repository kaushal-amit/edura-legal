'use client';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { MailPlus, ShieldAlert, Trash2, UserMinus } from 'lucide-react';
import {
  KNOWLEDGE_SOURCE_IDS, MODEL_TIERS, WORKSPACE_ROLES,
  type InvitationDTO, type KnowledgeSourceId, type MeDTO, type MemberDTO, type ModelTier, type WorkspaceRole, type WorkspaceSettings,
} from '@edura/shared';
import { api } from '@/lib/api';
import { TIER_LABELS } from '@/lib/assist';
import { errorMessage, useSources } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Input, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { SectionHeading } from './ProfileMemory';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const th = 'px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-4 py-2.5 align-middle text-[13px]';

export interface MembersResponse { members: MemberDTO[]; invitations: InvitationDTO[] }
export const useMembers = () => useQuery({ queryKey: ['admin', 'members'], queryFn: () => api.get<MembersResponse>('/admin/members') });

// ── Members & invitations ───────────────────────────────
export function MembersSection({ me }: { me: MeDTO }) {
  const t = useTranslations('settingsL.admin');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const data = useMembers();
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'members'] });
  const [removing, setRemoving] = useState<MemberDTO | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<WorkspaceRole>('member');
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  // Only an owner can grant the owner role.
  const grantable = WORKSPACE_ROLES.filter((r) => r !== 'owner' || me.role === 'owner');

  const invite = useMutation({
    mutationFn: () => api.post<InvitationDTO>('/admin/invitations', { email: email.trim(), role }),
    onSuccess: () => { toast.success(t('invitationCreated', { email: email.trim() })); setEmail(''); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/admin/invitations/${id}`),
    onSuccess: () => { toast.success(t('invitationRevoked')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const changeRole = useMutation({
    mutationFn: (v: { userId: string; role: WorkspaceRole }) => api.patch<MemberDTO>(`/admin/members/${v.userId}`, { role: v.role }),
    onSuccess: () => { toast.success(t('roleUpdated')); refresh(); qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: (e) => { toast.error(errorMessage(e)); refresh(); },
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.del(`/admin/members/${userId}`),
    onSuccess: () => { toast.success(t('memberRemoved')); setRemoving(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="flex flex-col gap-8">
      <section>
        <SectionHeading title={t('membersTitle')} description={t('membersDescription')} />
        <Card className="mb-4 p-4">
          <form onSubmit={(e) => { e.preventDefault(); if (validEmail) invite.mutate(); }} className="flex flex-wrap items-end gap-2">
            <div className="min-w-[220px] flex-1">
              <label htmlFor="invite-email" className="mb-1.5 block text-xs font-medium text-fg-muted">{t('inviteByEmail')}</label>
              <Input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('inviteEmailPlaceholder')} />
            </div>
            <Select value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)} aria-label={t('inviteRoleAria')} className="w-32">
              {grantable.map((r) => <option key={r} value={r} className="capitalize">{t(`roles.${r}`)}</option>)}
            </Select>
            <Button type="submit" loading={invite.isPending} disabled={!validEmail}><MailPlus className="h-4 w-4" /> {t('invite')}</Button>
          </form>
          <p className="mt-2 text-xs text-fg-subtle">{t('inviteHint')}</p>
        </Card>

        {data.isLoading && <Skeleton className="h-40 rounded-lg" />}
        {data.isError && <EmptyState title={t('membersLoadError')} description={errorMessage(data.error)} action={<Button variant="outline" onClick={() => data.refetch()}>{t('retry')}</Button>} />}
        {data.data && (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[620px]">
              <thead className="border-b border-border bg-surface-2/60">
                <tr><th className={th}>{t('colMember')}</th><th className={th}>{t('colRole')}</th><th className={th}>{t('colJoined')}</th><th className={th}><span className="sr-only">{t('colActions')}</span></th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.data.members.map((m) => {
                  const self = m.userId === me.user.id;
                  const locked = self || (m.role === 'owner' && me.role !== 'owner');
                  return (
                    <tr key={m.userId}>
                      <td className={td}>
                        <div className="font-medium">{m.name} {self && <span className="font-normal text-fg-subtle">{t('you')}</span>}</div>
                        <div className="text-xs text-fg-subtle">{m.email}</div>
                      </td>
                      <td className={td}>
                        <Select
                          value={m.role}
                          disabled={locked || changeRole.isPending}
                          onChange={(e) => changeRole.mutate({ userId: m.userId, role: e.target.value as WorkspaceRole })}
                          aria-label={t('roleFor', { name: m.name })}
                          className="w-28"
                        >
                          {WORKSPACE_ROLES.filter((r) => grantable.includes(r) || r === m.role).map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                        </Select>
                      </td>
                      <td className={`${td} whitespace-nowrap text-fg-muted`}>{fmtDate(m.joinedAt)}</td>
                      <td className={`${td} text-right`}>
                        <Button variant="ghost" size="icon" aria-label={t('removeName', { name: m.name })} disabled={locked} onClick={() => setRemoving(m)}><UserMinus className="h-4 w-4" /></Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </section>

      {data.data && data.data.invitations.length > 0 && (
        <section>
          <SectionHeading title={t('pendingTitle')} />
          <Card>
            <ul className="divide-y divide-border">
              {data.data.invitations.map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                  <span className="min-w-0 flex-1 truncate font-medium">{i.email}</span>
                  <Badge className="capitalize">{t(`roles.${i.role}`)}</Badge>
                  <span className="hidden text-xs text-fg-subtle sm:inline">{t('invitedOn', { date: fmtDate(i.createdAt) })}</span>
                  <Button variant="ghost" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}><Trash2 className="h-3.5 w-3.5" /> {t('revoke')}</Button>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}

      {removing && (
        <Dialog open onOpenChange={(o) => !o && setRemoving(null)}>
          <DialogContent title={t('removeTitle')} description={t('removeDescription', { name: removing.name, email: removing.email })} className="w-[min(440px,calc(100vw-32px))]">
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRemoving(null)}>{tc('cancel')}</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(removing.userId)}>{t('remove')}</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ── Workspace settings ──────────────────────────────────
function SettingRow({ title, description, children }: { title: string; description: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
      <div className="min-w-0 sm:max-w-[52%]">
        <div className="text-sm font-medium">{title}</div>
        <div className="mt-0.5 text-xs leading-relaxed text-fg-muted">{description}</div>
      </div>
      <div className="sm:flex sm:min-w-[240px] sm:justify-end">{children}</div>
    </div>
  );
}

const parseIps = (raw: string) => raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
const IP_RE = /^(\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?|[0-9a-f:]+(\/\d{1,3})?)$/i;

export function WorkspaceSettingsSection() {
  const t = useTranslations('settingsL.admin');
  const qc = useQueryClient();
  const saved = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<WorkspaceSettings>('/admin/settings') });
  const sources = useSources();
  const [form, setForm] = useState<WorkspaceSettings | null>(null);
  const [ipText, setIpText] = useState('');
  const [retentionText, setRetentionText] = useState('0');

  useEffect(() => {
    if (!saved.data) return;
    setForm(saved.data);
    setIpText(saved.data.ipAllowlist.join('\n'));
    setRetentionText(String(saved.data.retentionDays));
  }, [saved.data]);

  const ips = useMemo(() => parseIps(ipText), [ipText]);
  const badIps = ips.filter((ip) => !IP_RE.test(ip));
  const retention = Number(retentionText);
  const retentionValid = /^\d+$/.test(retentionText.trim()) && retention >= 0 && retention <= 3650;
  const next: WorkspaceSettings | null = form && { ...form, ipAllowlist: ips, retentionDays: retentionValid ? retention : form.retentionDays };
  const dirty = Boolean(next && saved.data && JSON.stringify(next) !== JSON.stringify({ ...saved.data, ipAllowlist: saved.data.ipAllowlist }));
  const valid = Boolean(next && next.allowedModelTiers.length > 0 && retentionValid && badIps.length === 0);

  const save = useMutation({
    mutationFn: () => api.put<WorkspaceSettings>('/admin/settings', next),
    onSuccess: (data) => {
      toast.success(t('settingsSaved'));
      qc.setQueryData(['admin', 'settings'], data);
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['sources'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (saved.isLoading || (!form && !saved.isError)) return <div className="space-y-3"><Skeleton className="h-7 w-56" /><Skeleton className="h-80 rounded-lg" /></div>;
  if (saved.isError || !form) return <EmptyState title={t('settingsLoadError')} description={errorMessage(saved.error)} action={<Button variant="outline" onClick={() => saved.refetch()}>{t('retry')}</Button>} />;

  const set = <K extends keyof WorkspaceSettings>(k: K, v: WorkspaceSettings[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const toggle = <T extends string>(list: T[], item: T, order: readonly T[]) => {
    const s = new Set(list);
    if (s.has(item)) s.delete(item); else s.add(item);
    return order.filter((x) => s.has(x));
  };

  return (
    <section>
      <SectionHeading title={t('settingsTitle')} description={t('settingsDescription')} />
      <Card>
        <div className="divide-y divide-border">
          <SettingRow title={t('sharingTitle')} description={t('sharingDescription')}>
            <Switch checked={form.sharingEnabled} onCheckedChange={(v) => set('sharingEnabled', v)} aria-label={t('sharingTitle')} />
          </SettingRow>

          <SettingRow title={t('tiersTitle')} description={t('tiersDescription')}>
            <div className="flex flex-col gap-2">
              {MODEL_TIERS.map((tier: ModelTier) => (
                <label key={tier} className="flex items-center gap-2.5 text-[13px]">
                  <Checkbox checked={form.allowedModelTiers.includes(tier)} onCheckedChange={() => set('allowedModelTiers', toggle(form.allowedModelTiers, tier, MODEL_TIERS))} />
                  <span className="font-medium">{TIER_LABELS[tier].label}</span>
                  <span className="text-xs text-fg-subtle">{TIER_LABELS[tier].hint}</span>
                </label>
              ))}
              {form.allowedModelTiers.length === 0 && <p className="text-xs text-negative">{t('tiersMin')}</p>}
            </div>
          </SettingRow>

          <SettingRow title={t('sourcesTitle')} description={t('sourcesDescription')}>
            <div className="flex flex-col gap-2">
              {KNOWLEDGE_SOURCE_IDS.map((id: KnowledgeSourceId) => {
                const info = sources.data?.find((s) => s.id === id);
                return (
                  <label key={id} className="flex items-center gap-2.5 text-[13px]">
                    <Checkbox checked={form.enabledSources.includes(id)} onCheckedChange={() => set('enabledSources', toggle(form.enabledSources, id, KNOWLEDGE_SOURCE_IDS))} />
                    <span className="font-medium">{info?.name ?? id}</span>
                    {info && <span className="text-xs text-fg-subtle">{info.jurisdiction}</span>}
                    {info && !info.configured && <Badge tone="caution">{t('notConfigured')}</Badge>}
                  </label>
                );
              })}
            </div>
          </SettingRow>

          <SettingRow title={t('retentionTitle')} description={t('retentionDescription')}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <div className="flex items-center gap-2">
                <Input value={retentionText} onChange={(e) => setRetentionText(e.target.value)} inputMode="numeric" aria-label={t('retentionAria')} aria-invalid={!retentionValid} className="w-24 text-right tabular-nums" />
                <span className="text-[13px] text-fg-muted">{t('days')}</span>
              </div>
              {!retentionValid ? <p className="text-xs text-negative">{t('retentionInvalid')}</p> : <p className="text-xs text-fg-subtle">{retention === 0 ? t('keptIndefinitely') : t('deletedAfter', { count: retention })}</p>}
            </div>
          </SettingRow>

          <SettingRow title={t('viewerTitle')} description={t('viewerDescription')}>
            <Switch checked={form.blockDownloadsForViewers} onCheckedChange={(v) => set('blockDownloadsForViewers', v)} aria-label={t('viewerAria')} />
          </SettingRow>

          <SettingRow title={t('memoryTitle')} description={t('memoryDescription')}>
            <Switch checked={form.memoryEnabled} onCheckedChange={(v) => set('memoryEnabled', v)} aria-label={t('memoryTitle')} />
          </SettingRow>

          <SettingRow
            title={t('ipTitle')}
            description={t('ipDescription')}
          >
            <div className="w-full sm:w-[280px]">
              <Textarea rows={4} value={ipText} onChange={(e) => setIpText(e.target.value)} aria-label={t('ipTitle')} aria-invalid={badIps.length > 0} placeholder={'203.0.113.0/24\n198.51.100.7'} className="font-mono text-xs" />
              {badIps.length > 0 && <p className="mt-1 text-xs text-negative">{t('ipInvalid', { list: badIps.slice(0, 3).join(', ') })}</p>}
              {ips.length > 0 && badIps.length === 0 && (
                <p className="mt-1 flex items-start gap-1.5 text-xs text-caution">
                  <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" /> {t('ipWarning')}
                </p>
              )}
            </div>
          </SettingRow>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border bg-surface-2/50 px-4 py-3">
          {dirty && <span className="mr-auto text-xs text-fg-muted">{t('unsaved')}</span>}
          <Button
            variant="ghost"
            disabled={!dirty || save.isPending}
            onClick={() => { if (saved.data) { setForm(saved.data); setIpText(saved.data.ipAllowlist.join('\n')); setRetentionText(String(saved.data.retentionDays)); } }}
          >
            {t('discard')}
          </Button>
          <Button loading={save.isPending} disabled={!dirty || !valid} onClick={() => save.mutate()}>{t('saveChanges')}</Button>
        </div>
      </Card>
    </section>
  );
}
