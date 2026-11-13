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
import { useModelTierLabels } from '@/components/vault/shared';
import { errorMessage, useSources } from '@/lib/hooks';
import { z } from 'zod';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, DialogFooter, ErrorState, Input, Select, SettingsCard, SettingsRow, SettingsSection, Skeleton, SkeletonRows, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { InviteLinksCard } from '@/components/activation/InviteLinks'; // Phase 13 — A1

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

const inviteSchema = z.object({ email: z.string().trim().min(1).email(), role: z.enum(WORKSPACE_ROLES) });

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
  const inviteForm = useZodForm(inviteSchema, { defaultValues: { email: '', role: 'member' as WorkspaceRole } });
  // Only an owner can grant the owner role.
  const grantable = WORKSPACE_ROLES.filter((r) => r !== 'owner' || me.role === 'owner');

  const invite = useMutation({
    mutationFn: (v: z.output<typeof inviteSchema>) => api.post<InvitationDTO>('/admin/invitations', v),
    onSuccess: (_d, v) => { toast.success(t('invitationCreated', { email: v.email })); inviteForm.reset({ email: '', role: v.role }); refresh(); },
    onError: (e) => inviteForm.setError('root', { message: errorMessage(e) }),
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
    <div className="flex flex-col gap-10">
      <SettingsSection title={t('membersTitle')} description={t('membersDescription')}>
        <Card className="p-4">
          <Form form={inviteForm} onSubmit={(v) => invite.mutateAsync(v).catch(() => undefined)} className="flex flex-wrap items-start gap-2">
            <FormField form={inviteForm} name="email" label={t('inviteByEmail')} className="min-w-[220px] flex-1">
              {(f) => <Input type="email" autoComplete="off" inputMode="email" placeholder={t('inviteEmailPlaceholder')} {...f} />}
            </FormField>
            <FormField form={inviteForm} name="role" label={t('inviteRoleAria')} className="w-32">
              {(f) => (
                <Select className="w-full" {...f}>
                  {grantable.map((r) => <option key={r} value={r} className="capitalize">{t(`roles.${r}`)}</option>)}
                </Select>
              )}
            </FormField>
            <SubmitButton form={inviteForm} className="mt-[22px]"><MailPlus className="h-4 w-4" /> {t('invite')}</SubmitButton>
            <FormRootError form={inviteForm} className="w-full" />
          </Form>
          <p className="mt-2 text-xs text-fg-subtle">{t('inviteHint')}</p>
        </Card>
        <InviteLinksCard me={me} />

        {data.isLoading && <SkeletonRows rows={4} />}
        {data.isError && <ErrorState title={t('membersLoadError')} description={errorMessage(data.error)} onRetry={() => data.refetch()} />}
        {data.data && (
          <TableContainer>
            <Table className="min-w-[620px]">
              <TableHeader>
                <TableRow><TableHead>{t('colMember')}</TableHead><TableHead>{t('colRole')}</TableHead><TableHead>{t('colJoined')}</TableHead><TableHead><span className="sr-only">{t('colActions')}</span></TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {data.data.members.map((m) => {
                  const self = m.userId === me.user.id;
                  const locked = self || (m.role === 'owner' && me.role !== 'owner');
                  return (
                    <TableRow key={m.userId}>
                      <TableCell>
                        <div className="font-medium">{m.name} {self && <span className="font-normal text-fg-subtle">{t('you')}</span>}</div>
                        <div className="text-xs text-fg-subtle">{m.email}</div>
                      </TableCell>
                      <TableCell>
                        <Select
                          value={m.role}
                          disabled={locked || changeRole.isPending}
                          onChange={(e) => changeRole.mutate({ userId: m.userId, role: e.target.value as WorkspaceRole })}
                          aria-label={t('roleFor', { name: m.name })}
                          className="w-28"
                        >
                          {WORKSPACE_ROLES.filter((r) => grantable.includes(r) || r === m.role).map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                        </Select>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-fg-muted">{fmtDate(m.joinedAt)}</TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="icon-sm" aria-label={t('removeName', { name: m.name })} disabled={locked} onClick={() => setRemoving(m)}><UserMinus className="h-4 w-4" /></Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </SettingsSection>

      {data.data && data.data.invitations.length > 0 && (
        <SettingsSection title={t('pendingTitle')}>
          <SettingsCard>
            {data.data.invitations.map((i) => (
              <div key={i.id} className="flex items-center gap-3 px-4 py-2.5 text-ui">
                <span className="min-w-0 flex-1 truncate font-medium">{i.email}</span>
                <Badge className="capitalize">{t(`roles.${i.role}`)}</Badge>
                <span className="hidden text-xs text-fg-subtle sm:inline">{t('invitedOn', { date: fmtDate(i.createdAt) })}</span>
                <Button variant="ghost" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}><Trash2 className="h-3.5 w-3.5" /> {t('revoke')}</Button>
              </div>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}

      {removing && (
        <Dialog open onOpenChange={(o) => !o && setRemoving(null)}>
          <DialogContent title={t('removeTitle')} description={t('removeDescription', { name: removing.name, email: removing.email })} className="w-[min(440px,calc(100vw-32px))]">
            <DialogFooter>
              <Button variant="ghost" onClick={() => setRemoving(null)}>{tc('cancel')}</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(removing.userId)}>{t('remove')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ── Workspace settings ──────────────────────────────────
function SettingRow({ title, description, children }: { title: string; description: React.ReactNode; children: React.ReactNode }) {
  return (
    <SettingsRow label={title} description={description} className="sm:items-start sm:gap-8 [&>div:first-child]:sm:max-w-[52%]">{children}</SettingsRow>
  );
}

const parseIps = (raw: string) => raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
const IP_RE = /^(\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?|[0-9a-f:]+(\/\d{1,3})?)$/i;

const settingsSchema = z.object({
  sharingEnabled: z.boolean(),
  allowedModelTiers: z.array(z.enum(MODEL_TIERS)).min(1),
  enabledSources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)),
  retentionDays: z.coerce.number().int().min(0).max(3650),
  blockDownloadsForViewers: z.boolean(),
  memoryEnabled: z.boolean(),
  ipText: z.string().refine((v) => parseIps(v).every((ip) => IP_RE.test(ip)), { message: 'validation.invalid' }),
});
type SettingsValues = z.input<typeof settingsSchema>;
const toValues = (s: WorkspaceSettings): SettingsValues => ({
  sharingEnabled: s.sharingEnabled, allowedModelTiers: s.allowedModelTiers, enabledSources: s.enabledSources,
  retentionDays: s.retentionDays, blockDownloadsForViewers: s.blockDownloadsForViewers, memoryEnabled: s.memoryEnabled,
  ipText: s.ipAllowlist.join('\n'),
});

export function WorkspaceSettingsSection() {
  const saved = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get<WorkspaceSettings>('/admin/settings') });
  const t = useTranslations('settingsL.admin');
  if (saved.isError) return <ErrorState title={t('settingsLoadError')} description={errorMessage(saved.error)} onRetry={() => saved.refetch()} />;
  if (!saved.data) return <div className="space-y-3"><Skeleton className="h-7 w-56" /><Skeleton className="h-80 rounded-lg" /></div>;
  return <WorkspaceSettingsForm saved={saved.data} />;
}

function WorkspaceSettingsForm({ saved }: { saved: WorkspaceSettings }) {
  const t = useTranslations('settingsL.admin');
  const tierLabels = useModelTierLabels();
  const qc = useQueryClient();
  const sources = useSources();
  const form = useZodForm(settingsSchema, { defaultValues: toValues(saved) });
  // A refetch after someone else saves updates the form, unless the person is mid-edit.
  useEffect(() => { if (!form.formState.isDirty) form.reset(toValues(saved)); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const v = form.watch();
  const ips = useMemo(() => parseIps(v.ipText ?? ''), [v.ipText]);
  const badIps = ips.filter((ip) => !IP_RE.test(ip));
  const retention = Number(v.retentionDays);
  const retentionOk = !form.formState.errors.retentionDays;
  const dirty = form.formState.isDirty;

  const save = useMutation({
    mutationFn: (body: WorkspaceSettings) => api.put<WorkspaceSettings>('/admin/settings', body),
    onSuccess: (data) => {
      toast.success(t('settingsSaved'));
      qc.setQueryData(['admin', 'settings'], data);
      form.reset(toValues(data));
      qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['sources'] });
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const submit = (x: z.output<typeof settingsSchema>) => {
    const { ipText, ...rest } = x;
    return save.mutateAsync({ ...saved, ...rest, ipAllowlist: parseIps(ipText) }).catch(() => undefined);
  };

  const set = <K extends keyof SettingsValues>(k: K, val: SettingsValues[K]) => form.setValue(k, val as never, { shouldDirty: true, shouldValidate: true });
  const toggle = <T extends string>(list: T[], item: T, order: readonly T[]) => {
    const s = new Set(list);
    if (s.has(item)) s.delete(item); else s.add(item);
    return order.filter((x) => s.has(x));
  };

  return (
    <Form form={form} onSubmit={submit}>
      <SettingsSection title={t('settingsTitle')} description={t('settingsDescription')}>
        <Card>
          <div className="divide-y divide-border">
            <SettingRow title={t('sharingTitle')} description={t('sharingDescription')}>
              <Switch checked={v.sharingEnabled} onCheckedChange={(x) => set('sharingEnabled', x)} aria-label={t('sharingTitle')} />
            </SettingRow>

            <SettingRow title={t('tiersTitle')} description={t('tiersDescription')}>
              <div className="flex flex-col gap-2">
                {MODEL_TIERS.map((tier: ModelTier) => (
                  <label key={tier} className="flex items-center gap-2.5 text-ui">
                    <Checkbox checked={v.allowedModelTiers.includes(tier)} onCheckedChange={() => set('allowedModelTiers', toggle(v.allowedModelTiers, tier, MODEL_TIERS))} />
                    <span className="font-medium">{tierLabels[tier].label}</span>
                    <span className="text-xs text-fg-subtle">{tierLabels[tier].assistHint}</span>
                  </label>
                ))}
                {v.allowedModelTiers.length === 0 && <p role="alert" className="text-xs text-negative">{t('tiersMin')}</p>}
              </div>
            </SettingRow>

            <SettingRow title={t('sourcesTitle')} description={t('sourcesDescription')}>
              <div className="flex flex-col gap-2">
                {KNOWLEDGE_SOURCE_IDS.map((id: KnowledgeSourceId) => {
                  const info = sources.data?.find((s) => s.id === id);
                  return (
                    <label key={id} className="flex items-center gap-2.5 text-ui">
                      <Checkbox checked={v.enabledSources.includes(id)} onCheckedChange={() => set('enabledSources', toggle(v.enabledSources, id, KNOWLEDGE_SOURCE_IDS))} />
                      <span className="font-medium">{info?.name ?? id}</span>
                      {info && <span className="text-xs text-fg-subtle">{info.jurisdiction}</span>}
                      {info && !info.configured && <Badge variant="dot" tone="caution">{t('notConfigured')}</Badge>}
                    </label>
                  );
                })}
              </div>
            </SettingRow>

            <SettingRow title={t('retentionTitle')} description={t('retentionDescription')}>
              <div className="flex flex-col items-start gap-1 sm:items-end">
                <div className="flex items-center gap-2">
                  <Input inputMode="numeric" aria-label={t('retentionAria')} aria-invalid={!retentionOk} className="w-24 text-right tabular-nums" {...form.register('retentionDays')} />
                  <span className="text-ui text-fg-muted">{t('days')}</span>
                </div>
                {!retentionOk
                  ? <p role="alert" className="text-xs text-negative">{t('retentionInvalid')}</p>
                  : <p className="text-xs text-fg-subtle">{retention === 0 ? t('keptIndefinitely') : t('deletedAfter', { count: retention })}</p>}
              </div>
            </SettingRow>

            <SettingRow title={t('viewerTitle')} description={t('viewerDescription')}>
              <Switch checked={v.blockDownloadsForViewers} onCheckedChange={(x) => set('blockDownloadsForViewers', x)} aria-label={t('viewerAria')} />
            </SettingRow>

            <SettingRow title={t('memoryTitle')} description={t('memoryDescription')}>
              <Switch checked={v.memoryEnabled} onCheckedChange={(x) => set('memoryEnabled', x)} aria-label={t('memoryTitle')} />
            </SettingRow>

            <SettingRow title={t('ipTitle')} description={t('ipDescription')}>
              <div className="w-full sm:w-[280px]">
                <Textarea rows={4} aria-label={t('ipTitle')} aria-invalid={badIps.length > 0} placeholder={'203.0.113.0/24\n198.51.100.7'} className="font-mono text-xs" {...form.register('ipText')} />
                {badIps.length > 0 && <p role="alert" className="mt-1 text-xs text-negative">{t('ipInvalid', { list: badIps.slice(0, 3).join(', ') })}</p>}
                {ips.length > 0 && badIps.length === 0 && (
                  <p className="mt-1 flex items-start gap-1.5 text-xs text-caution">
                    <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" /> {t('ipWarning')}
                  </p>
                )}
              </div>
            </SettingRow>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t border-border bg-surface-raised px-4 py-3">
            {dirty && <span className="mr-auto text-xs text-fg-muted">{t('unsaved')}</span>}
            <FormRootError form={form} className="mr-auto" />
            <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => form.reset(toValues(saved))}>{t('discard')}</Button>
            <SubmitButton form={form} loading={save.isPending} disabled={!dirty}>{t('saveChanges')}</SubmitButton>
          </div>
        </Card>
      </SettingsSection>
    </Form>
  );
}
