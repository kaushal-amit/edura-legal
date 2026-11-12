'use client';
// Phase 7 — D3: accept some suggested redlines, then re-run the remaining rules in the light of them.
import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { ContractFindingDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent } from '@/components/ui';
import { api } from '@/lib/api';
import { errText, LabelChip } from '../shared';

export function AcceptRerunDialog({ contractId, findings, open, onOpenChange, onDone }: {
  contractId: string; findings: ContractFindingDTO[]; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void;
}) {
  const t = useTranslations('playbookP7');
  const candidates = useMemo(() => findings.filter((f) => f.status === 'done' && f.suggestedRedline?.trim()), [findings]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => { if (open) setSelected(new Set()); }, [open]);
  const rest = findings.filter((f) => !selected.has(f.id) && f.status !== 'accepted' && f.status !== 'rejected' && f.label !== 'aligned').length;

  const go = useMutation({
    mutationFn: () => api.post<{ accepted: number; pending: number }>(`/contracts/${contractId}/p7/accept-rerun`, { acceptFindingIds: [...selected] }),
    onSuccess: (r) => { toast.success(t('accept.done', { accepted: r.accepted, pending: r.pending })); onOpenChange(false); onDone(); },
    onError: (e) => toast.error(errText(e, t('accept.failed'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('accept.title')} description={t('accept.description')} className="max-w-xl">
        {!candidates.length ? <p className="text-sm text-fg-muted">{t('accept.none')}</p> : (
          <ul className="max-h-[50vh] space-y-1.5 overflow-auto">
            {candidates.map((f) => (
              <li key={f.id}>
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-surface-2">
                  <Checkbox checked={selected.has(f.id)} onCheckedChange={(v) => setSelected((s) => { const n = new Set(s); if (v) n.add(f.id); else n.delete(f.id); return n; })} aria-label={f.ruleTitle} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 font-medium">{f.ruleTitle}<LabelChip label={f.label} /></span>
                    <span className="line-clamp-2 text-xs text-fg-muted">{f.suggestedRedline}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-fg-muted">{t('accept.rest', { n: rest })}</p>
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button onClick={() => go.mutate()} loading={go.isPending} disabled={!selected.size && !rest}>{t('accept.go')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Downloads the review memo (.docx). */
export async function downloadReviewMemo(contractId: string): Promise<void> {
  const res = await fetch(api.url(`/contracts/${contractId}/p7/memo`), { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? res.statusText);
  }
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name ? decodeURIComponent(name) : 'review-memo.docx';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
