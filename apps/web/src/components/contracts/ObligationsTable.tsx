'use client';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { OBLIGATION_STATUSES, type Citation, type ObligationDTO, type ObligationStatus } from '@edura/shared';
import { Badge, Select } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errText } from './shared';

function dueTone(due: string | null, status: ObligationStatus): 'negative' | 'caution' | 'neutral' {
  if (!due || status !== 'open') return 'neutral';
  const days = (new Date(due + 'T00:00:00').getTime() - Date.now()) / 86_400_000;
  return days < 0 ? 'negative' : days <= 14 ? 'caution' : 'neutral';
}

export function ObligationsTable({ rows, showContract, canEdit, queryKey, onCite }: {
  rows: ObligationDTO[]; showContract?: boolean; canEdit: boolean; queryKey: readonly unknown[];
  onCite: (c: Citation, all: Citation[]) => void;
}) {
  const t = useTranslations('contracts.obligationsTable');
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (v: { id: string; status: ObligationStatus }) => api.patch<ObligationDTO>(`/obligations/${v.id}`, { status: v.status }),
    onSuccess: (o) => {
      qc.setQueryData<ObligationDTO[]>(queryKey, (list) => list?.map((x) => (x.id === o.id ? o : x)));
      toast.success(t('updated'));
    },
    onError: (e) => toast.error(errText(e, t('updateError'))),
  });
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[820px] text-left text-[13px]">
        <thead className="bg-surface-2 text-xs text-fg-muted">
          <tr>
            {showContract && <th className="px-3 py-2 font-medium">{t('colContract')}</th>}
            <th className="px-3 py-2 font-medium">{t('colParty')}</th>
            <th className="px-3 py-2 font-medium">{t('colObligation')}</th>
            <th className="px-3 py-2 font-medium">{t('colCategory')}</th>
            <th className="px-3 py-2 font-medium">{t('colDue')}</th>
            <th className="px-3 py-2 font-medium">{t('colStatus')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.id} className={cn('border-t border-border align-top', o.status !== 'open' && 'text-fg-muted')}>
              {showContract && (
                <td className="max-w-[200px] px-3 py-2"><Link href={`/contracts/${o.contractId}?tab=obligations`} className="line-clamp-2 font-medium hover:underline">{o.contractTitle}</Link></td>
              )}
              <td className="whitespace-nowrap px-3 py-2 font-medium">{o.party || '—'}</td>
              <td className="max-w-[440px] px-3 py-2"><Markdown content={o.description} citations={o.citations} onCite={(c) => onCite(c, o.citations)} className="text-[13px]" /></td>
              <td className="px-3 py-2"><Badge>{o.category}</Badge></td>
              <td className="px-3 py-2">
                {o.dueDate && <Badge tone={dueTone(o.dueDate, o.status)}>{o.dueDate}</Badge>}
                {o.timing && <div className="mt-0.5 text-xs text-fg-muted">{o.timing}</div>}
                {!o.dueDate && !o.timing && <span className="text-xs text-fg-subtle">—</span>}
              </td>
              <td className="px-3 py-2">
                {canEdit ? (
                  <Select value={o.status} onChange={(e) => update.mutate({ id: o.id, status: e.target.value as ObligationStatus })} className="h-7 w-24 text-xs" aria-label={t('statusAria')}>
                    {OBLIGATION_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
                  </Select>
                ) : <Badge>{t(`statuses.${o.status}`)}</Badge>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
