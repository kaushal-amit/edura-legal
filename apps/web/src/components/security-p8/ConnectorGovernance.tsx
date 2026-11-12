'use client';
// Phase 8 — S: connector governance in Settings → Connectors: tools blocked because their description changed since
// approval (review and re-approve), and per-group enablement.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ShieldAlert, Users } from 'lucide-react';
import type { ConnectorDTO, GroupDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Checkbox, Popover, PopoverContent, PopoverTrigger } from '@/components/ui';

export function BlockedToolBadge({ connector, tool }: { connector: ConnectorDTO; tool: string }) {
  const t = useTranslations('securityP8.connectors');
  const qc = useQueryClient();
  const approve = useMutation({
    mutationFn: () => api.post<ConnectorDTO>(`/connectors/${connector.id}/approve`, { tools: [tool] }),
    onSuccess: () => { toast.success(t('approved', { tool })); void qc.invalidateQueries({ queryKey: ['connectors'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <Badge variant="dot" tone="negative"><ShieldAlert className="h-3 w-3" /> {t('blocked')}</Badge>
      <span className="text-xs text-fg-muted">{t('blockedHelp')}</span>
      <Button size="sm" variant="secondary" loading={approve.isPending} onClick={() => approve.mutate()}>{t('approve')}</Button>
    </div>
  );
}

export function ConnectorGovernanceBar({ connector }: { connector: ConnectorDTO }) {
  const t = useTranslations('securityP8.connectors');
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<GroupDTO[]>('/groups') });
  const [picked, setPicked] = useState<Set<string>>(new Set(connector.groupIds ?? []));
  useEffect(() => { setPicked(new Set(connector.groupIds ?? [])); }, [connector.groupIds]);
  const save = useMutation({
    mutationFn: () => api.put<ConnectorDTO>(`/connectors/${connector.id}/groups`, { groupIds: [...picked] }),
    onSuccess: () => { toast.success(t('groupsSaved')); void qc.invalidateQueries({ queryKey: ['connectors'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const current = connector.groupIds ?? [];
  const names = (groups.data ?? []).filter((g) => current.includes(g.id)).map((g) => g.name);
  const blocked = connector.blockedTools ?? [];
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <Users className="h-3.5 w-3.5" />
        <span>{current.length ? t('onlyGroups', { groups: names.join(', ') || current.length }) : t('everyone')}</span>
        {blocked.length > 0 && <Badge variant="dot" tone="negative">{t('changedCount', { count: blocked.length })}</Badge>}
      </div>
      <Popover>
        <PopoverTrigger asChild><Button size="sm" variant="secondary">{t('groups')}</Button></PopoverTrigger>
        <PopoverContent className="w-72 p-3">
          <p className="mb-2 text-xs text-fg-muted">{t('groupsHint')}</p>
          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {(groups.data ?? []).length === 0 && <p className="text-xs text-fg-subtle">{t('noGroups')}</p>}
            {(groups.data ?? []).map((g) => (
              <label key={g.id} className="flex items-center gap-2 text-ui">
                <Checkbox checked={picked.has(g.id)} onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(g.id); else n.delete(g.id); return n; })} />
                {g.name}
              </label>
            ))}
          </div>
          <div className="mt-3 flex justify-end">
            <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>{t('saveGroups')}</Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
