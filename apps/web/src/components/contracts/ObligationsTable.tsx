'use client';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { OBLIGATION_STATUSES, type Citation, type ObligationDTO, type ObligationStatus } from '@edura/shared';
import { Badge, Select, StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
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
    // Optimistic: flip the status at once, roll back if the API refuses.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<ObligationDTO[]>(queryKey);
      qc.setQueryData<ObligationDTO[]>(queryKey, (list) => list?.map((x) => (x.id === v.id ? { ...x, status: v.status } : x)));
      return { prev };
    },
    onSuccess: (o) => {
      qc.setQueryData<ObligationDTO[]>(queryKey, (list) => list?.map((x) => (x.id === o.id ? o : x)));
      toast.success(t('updated'));
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev); toast.error(errText(e, t('updateError'))); },
    onSettled: () => { void qc.invalidateQueries({ queryKey }); },
  });
  return (
    <TableContainer className="max-h-[70vh]">
      <Table className="min-w-[820px]">
        <TableHeader>
          <TableRow>
            {showContract && <TableHead>{t('colContract')}</TableHead>}
            <TableHead>{t('colParty')}</TableHead>
            <TableHead>{t('colObligation')}</TableHead>
            <TableHead>{t('colCategory')}</TableHead>
            <TableHead>{t('colDue')}</TableHead>
            <TableHead className="w-28">{t('colStatus')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((o) => {
            const muted = o.status !== 'open';
            return (
              <TableRow key={o.id} className="align-top">
                {showContract && (
                  <TableCell className="max-w-[200px] py-3 align-top">
                    <Link href={`/contracts/${o.contractId}?tab=obligations`} className="line-clamp-2 font-medium text-fg hover:text-accent hover:underline">{o.contractTitle}</Link>
                  </TableCell>
                )}
                <TableCell className={cn('whitespace-nowrap py-3 align-top font-medium', muted && 'text-fg-muted')}>{o.party || '—'}</TableCell>
                <TableCell className={cn('max-w-[440px] py-3 align-top', muted && 'text-fg-muted')}>
                  <Markdown content={o.description} citations={o.citations} onCite={(c) => onCite(c, o.citations)} className="!text-ui !leading-relaxed [&_p]:!my-0" />
                </TableCell>
                <TableCell className="whitespace-nowrap py-3 align-top text-fg-muted">{o.category}</TableCell>
                <TableCell className="py-3 align-top">
                  {o.dueDate && <Badge variant="dot" tone={dueTone(o.dueDate, o.status)} className="tabular-nums">{o.dueDate}</Badge>}
                  {o.timing && <div className="mt-0.5 text-xs text-fg-subtle">{o.timing}</div>}
                  {!o.dueDate && !o.timing && <span className="text-xs text-fg-subtle">—</span>}
                </TableCell>
                <TableCell className="py-2.5 align-top">
                  {canEdit ? (
                    <Select value={o.status} onChange={(e) => update.mutate({ id: o.id, status: e.target.value as ObligationStatus })} className="h-7 w-24 text-xs" aria-label={t('statusAria')}>
                      {OBLIGATION_STATUSES.map((s) => <option key={s} value={s}>{t(`statuses.${s}`)}</option>)}
                    </Select>
                  ) : <StatusDot tone={o.status === 'open' ? 'caution' : o.status === 'done' ? 'positive' : 'neutral'} label={t(`statuses.${o.status}`)} />}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
