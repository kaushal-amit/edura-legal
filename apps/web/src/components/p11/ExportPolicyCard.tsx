'use client';
// Phase 11 — B3: the sensitive-exports capability. Settings → Audit log: which roles hold it (owners decide);
// Settings → API keys: grant it per key (admins who hold it).
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { SENSITIVE_EXPORT_ROLE_CHOICES, type ApiKeyDTO, type ExportPolicyDTO, type SensitiveExportRole } from '@edura/shared';
import { Button, Checkbox, Notice, SettingsCard, SettingsRow, SettingsSection, Skeleton, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';

export const EXPORT_POLICY_KEY = ['export-policy'] as const;
export const useExportPolicy = () => useQuery({ queryKey: EXPORT_POLICY_KEY, queryFn: () => api.get<ExportPolicyDTO>('/admin/export-policy'), staleTime: 60_000 });

export function ExportPolicyCard() {
  const t = useTranslations('p11.exports');
  const me = useMe();
  const qc = useQueryClient();
  const policy = useExportPolicy();
  const [roles, setRoles] = React.useState<SensitiveExportRole[] | null>(null);
  React.useEffect(() => { if (policy.data) setRoles(policy.data.roles); }, [policy.data]);
  const owner = me.data?.role === 'owner';
  const save = useMutation({
    mutationFn: (r: SensitiveExportRole[]) => api.put<ExportPolicyDTO>('/admin/export-policy', { roles: r }),
    onSuccess: (d) => { qc.setQueryData(EXPORT_POLICY_KEY, d); toast.success(t('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dirty = !!roles && !!policy.data && [...roles].sort().join() !== [...policy.data.roles].sort().join();
  return (
    <SettingsSection title={t('title')} description={t('description')}
      actions={owner ? <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => roles && save.mutate(roles)}>{t('save')}</Button> : undefined}>
      <Notice tone="warning">{t('warning')}</Notice>
      {!roles ? <Skeleton className="h-36 rounded-lg" /> : (
        <SettingsCard>
          {SENSITIVE_EXPORT_ROLE_CHOICES.map((r) => (
            <SettingsRow key={r} label={t(`roles.${r}`)} description={r === 'owner' ? t('ownerAlways') : undefined}>
              <Checkbox
                checked={roles.includes(r)} disabled={!owner || r === 'owner'} aria-label={t(`roles.${r}`)}
                onCheckedChange={(v) => setRoles((cur) => (v === true ? [...new Set([...(cur ?? []), r])] : (cur ?? []).filter((x) => x !== r)))}
              />
            </SettingsRow>
          ))}
        </SettingsCard>
      )}
      {!owner && <p className="text-xs text-fg-subtle">{t('ownersOnly')}</p>}
    </SettingsSection>
  );
}

/** Admin switch on an API key row: grant or remove the sensitive-exports capability. */
export function KeySensitiveToggle({ apiKey, queryKey }: { apiKey: ApiKeyDTO; queryKey: readonly unknown[] }) {
  const t = useTranslations('p11.exports');
  const qc = useQueryClient();
  const policy = useExportPolicy();
  const set = useMutation({
    mutationFn: (enabled: boolean) => api.put<ApiKeyDTO>(`/api-keys/${apiKey.id}/sensitive-exports`, { enabled }),
    onMutate: async (enabled) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<ApiKeyDTO[]>(queryKey);
      qc.setQueryData<ApiKeyDTO[]>(queryKey, (l) => l?.map((k) => (k.id === apiKey.id ? { ...k, sensitiveExports: enabled } : k)));
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev); toast.error(errorMessage(e)); },
    onSuccess: (_d, enabled) => toast.success(enabled ? t('keyOn') : t('keyOff')),
    onSettled: () => qc.invalidateQueries({ queryKey }),
  });
  if (apiKey.status !== 'active') return null;
  return (
    <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-2xs text-fg-muted">
      <Switch checked={!!apiKey.sensitiveExports} disabled={!policy.data?.canExport} onCheckedChange={(v) => set.mutate(v)} aria-label={t('keyToggle', { name: apiKey.name })} />
      {t('key')}
    </label>
  );
}
