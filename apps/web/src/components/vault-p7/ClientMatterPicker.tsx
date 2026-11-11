'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ClientMatterDTO, ClientMatterGateDTO } from '@edura/shared';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { Select, errMsg } from '@/components/vault/shared';

type Resource = 'thread' | 'project' | 'grid';

/** All active client matters of the workspace (shared by the pickers). */
export function useClientMatters() {
  return useQuery({ queryKey: ['client-matters'], queryFn: () => api.get<ClientMatterDTO[]>('/governance/client-matters'), staleTime: 60_000 });
}

export const clientMatterLabel = (c: Pick<ClientMatterDTO, 'clientNumber' | 'matterNumber' | 'clientName' | 'matterName'>) =>
  `${c.clientNumber}-${c.matterNumber}${c.clientName || c.matterName ? ' · ' + [c.clientName, c.matterName].filter(Boolean).join(' / ') : ''}`;

/**
 * Tags a thread, project or grid with a client and matter number. Used in the project controls and, for Assist, in
 * the thread header / composer (`resourceType="thread"`). `onChange` fires after the tag is saved.
 */
export function ClientMatterPicker({ resourceType, resourceId, disabled, onChange, className }: {
  resourceType: Resource; resourceId: string; disabled?: boolean; onChange?: (cm: ClientMatterDTO | null) => void; className?: string;
}) {
  const t = useTranslations('vaultP7.clientMatter');
  const qc = useQueryClient();
  const list = useClientMatters();
  const key = ['client-matter-tag', resourceType, resourceId];
  const tag = useQuery({
    queryKey: key,
    queryFn: () => api.get<{ clientMatter: ClientMatterDTO | null }>(`/governance/client-matters/tag?resourceType=${resourceType}&resourceId=${resourceId}`),
  });
  const save = useMutation({
    mutationFn: (clientMatterId: string | null) => api.post<void>('/governance/client-matters/tag', { resourceType, resourceId, clientMatterId }),
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['client-matter-gate'] });
      qc.invalidateQueries({ queryKey: ['project-controls'] });
      onChange?.(id ? list.data?.find((c) => c.id === id) ?? null : null);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const current = tag.data?.clientMatter?.id ?? '';
  const options = list.data ?? [];
  return (
    <Select
      aria-label={t('label')} className={className} disabled={disabled || save.isPending || list.isLoading}
      value={current} onChange={(e) => save.mutate(e.target.value || null)}
    >
      <option value="">{t('choose')}</option>
      {tag.data?.clientMatter && !options.some((o) => o.id === current) && <option value={current}>{clientMatterLabel(tag.data.clientMatter)}</option>}
      {options.map((c) => <option key={c.id} value={c.id}>{clientMatterLabel(c)}</option>)}
    </Select>
  );
}

/** Gate state for a thread's first Assist query (poll before sending; the server enforces it regardless). */
export function useClientMatterGate(threadId: string | null | undefined) {
  return useQuery({
    queryKey: ['client-matter-gate', threadId],
    enabled: !!threadId,
    queryFn: () => api.get<ClientMatterGateDTO>(`/governance/client-matters/gate?threadId=${threadId}`),
  });
}

/**
 * Banner for the Assist composer: asks for a client matter (picker) and, when required, the policy acknowledgement.
 * Renders nothing when the gate is open.
 */
export function ClientMatterGate({ threadId }: { threadId: string }) {
  const t = useTranslations('vaultP7.clientMatter');
  const qc = useQueryClient();
  const gate = useClientMatterGate(threadId);
  const ack = useMutation({
    mutationFn: (id: string) => api.post<void>(`/governance/client-matters/${id}/ack`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['client-matter-gate', threadId] }); toast.success(t('ackDone')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const g = gate.data;
  if (!g || g.state === 'ok') return null;
  return (
    <div role="status" className="mb-2 rounded-[var(--radius)] border border-border bg-surface-2 p-3 text-sm" data-testid="client-matter-gate">
      {g.state === 'client_matter_required' ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <span className="text-fg-muted">{t('required')}</span>
          <ClientMatterPicker resourceType="thread" resourceId={threadId} className="sm:w-72" />
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4 text-accent" />{t('ackTitle')}</div>
          <p className="whitespace-pre-wrap text-fg-muted">{g.policyText || t('ackBody')}</p>
          <Button size="sm" loading={ack.isPending} onClick={() => g.tagged && ack.mutate(g.tagged.id)}>{t('ackButton')}</Button>
        </div>
      )}
    </div>
  );
}
