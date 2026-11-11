'use client';
/** Phase 7 F5 (admin): turn memory on or off for chosen user groups. Settings → Memory (or Features) renders this panel. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { MemoryPolicyDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { Select, Spinner } from '@/components/ui';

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
  if (q.isLoading) return <p className="flex items-center gap-2 text-sm text-fg-muted"><Spinner className="h-4 w-4" /></p>;
  if (!q.data) return null;
  const { groups, workspaceEnabled } = q.data;
  return (
    <section aria-labelledby="mem-groups-h" className="rounded-lg border border-border bg-surface p-4">
      <h3 id="mem-groups-h" className="text-sm font-semibold">{t('title')}</h3>
      <p className="mt-1 text-[13px] text-fg-muted">{t('description')}</p>
      <p className="mt-1 text-[12px] text-fg-subtle">{t('workspaceState', { state: workspaceEnabled ? t('on') : t('off') })}</p>
      {groups.length === 0 ? (
        <p className="mt-3 text-[13px] text-fg-subtle">{t('empty')}</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {groups.map((g) => (
            <li key={g.groupId} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate text-[13px]">{g.groupName}</span>
              <Select
                aria-label={t('groupLabel', { name: g.groupName })}
                value={g.enabled === null ? 'inherit' : g.enabled ? 'on' : 'off'}
                onChange={(e) => save.mutate({ groupId: g.groupId, rule: e.target.value as Rule })}
                disabled={save.isPending}
                className="h-8 w-44 text-xs"
              >
                <option value="inherit">{t('inherit')}</option>
                <option value="on">{t('on')}</option>
                <option value="off">{t('off')}</option>
              </Select>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
