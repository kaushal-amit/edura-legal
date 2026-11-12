'use client';
/** Phase 7 F5 (admin): turn memory on or off for chosen user groups. Settings → Memory (or Features) renders this panel. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { MemoryPolicyDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { Card, EmptyState, ErrorState, Select, SettingsCard, SettingsRow, SettingsSection, Skeleton, StatusDot } from '@/components/ui';

type Rule = 'inherit' | 'on' | 'off';

export function MemoryGroupsPanel() {
  const t = useTranslations('filesP7.memoryPolicy');
  const qc = useQueryClient();
  const q = useQuery<MemoryPolicyDTO>({ queryKey: ['memory-p7', 'policy'], queryFn: () => api.get<MemoryPolicyDTO>('/memory-p7/policy') });
  const save = useMutation({
    mutationFn: (v: { groupId: string; rule: Rule }) => api.put<MemoryPolicyDTO>('/memory-p7/policy', { groups: [{ groupId: v.groupId, enabled: v.rule === 'inherit' ? null : v.rule === 'on' }] }),
    onSuccess: (d) => { qc.setQueryData(['memory-p7', 'policy'], d); toast.success(t('saved')); },
    onError: () => toast.error(t('failed')),
  });
  if (q.isLoading) return <Skeleton className="h-40 rounded-lg" />;
  if (q.isError || !q.data) return <ErrorState title={t('title')} onRetry={() => q.refetch()} />;
  const { groups, workspaceEnabled } = q.data;
  return (
    <SettingsSection title={t('title')} description={t('description')} actions={<StatusDot tone={workspaceEnabled ? 'positive' : 'neutral'} label={t('workspaceState', { state: workspaceEnabled ? t('on') : t('off') })} />}>
      {groups.length === 0 ? (
        <Card><EmptyState compact title={t('empty')} /></Card>
      ) : (
        <SettingsCard>
          {groups.map((g) => (
            <SettingsRow key={g.groupId} label={g.groupName} htmlFor={`mem-g-${g.groupId}`}>
              <Select
                id={`mem-g-${g.groupId}`}
                aria-label={t('groupLabel', { name: g.groupName })}
                value={g.enabled === null ? 'inherit' : g.enabled ? 'on' : 'off'}
                onChange={(e) => save.mutate({ groupId: g.groupId, rule: e.target.value as Rule })}
                disabled={save.isPending}
                className="w-44"
              >
                <option value="inherit">{t('inherit')}</option>
                <option value="on">{t('on')}</option>
                <option value="off">{t('off')}</option>
              </Select>
            </SettingsRow>
          ))}
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
