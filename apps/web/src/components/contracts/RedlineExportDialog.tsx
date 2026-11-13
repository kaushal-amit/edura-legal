'use client';
// Phase 14 — F1: the redline export safeguard. A walkthrough exported a .docx with 0 tracked changes and no warning
// (nothing had been accepted), so the user could have sent an unchanged document as "the mark-up". Before export
// this shows how many tracked changes the file will hold, lists the edits that could not be placed, and asks for
// an explicit confirmation when the file would have none.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { RedlineInclude, RedlinePreviewDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, Label, Notice, SegmentedControl, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from './shared';

export function RedlineExportDialog({ contractId, open, onOpenChange, busy, onExport }: {
  contractId: string; open: boolean; onOpenChange: (v: boolean) => void; busy?: boolean;
  onExport: (opts: { include: RedlineInclude; allowEmpty: boolean }) => void;
}) {
  const t = useTranslations('quickwinsP14.redline');
  const preview = (include: RedlineInclude) => ({
    queryKey: ['contract-redline-preview', contractId, include] as const,
    queryFn: () => api.get<RedlinePreviewDTO>(`/contracts/${contractId}/export/preview?include=${include}`),
    enabled: open, staleTime: 0, gcTime: 0,
  });
  const accepted = useQuery(preview('accepted'));
  const suggested = useQuery(preview('suggested'));
  const [include, setInclude] = useState<RedlineInclude>('accepted');
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  // Default to the accepted edits when there are some; otherwise offer the open suggestions first.
  useEffect(() => {
    if (accepted.data && suggested.data) setInclude(accepted.data.trackedChanges > 0 || !suggested.data.trackedChanges ? 'accepted' : 'suggested');
  }, [accepted.data, suggested.data]);
  useEffect(() => { setConfirmEmpty(false); }, [include]);

  const q = include === 'accepted' ? accepted : suggested;
  const p = q.data;
  const empty = !!p && p.trackedChanges === 0;
  const reason = (r: string) => (t.has(`reason.${r}`) ? t(`reason.${r}`) : r);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')}>
        {accepted.isLoading || suggested.isLoading ? (
          <div className="space-y-2"><Skeleton className="h-9 w-full" /><Skeleton className="h-16 w-full" /></div>
        ) : q.isError ? (
          <Notice tone="critical">{errText(q.error, t('previewFailed'))}</Notice>
        ) : p && (
          <div className="space-y-4 text-ui">
            <SegmentedControl<RedlineInclude>
              aria-label={t('includeLabel')} value={include} onValueChange={setInclude} className="w-full [&>button]:flex-1"
              options={[
                { value: 'accepted', label: t('acceptedOption', { count: accepted.data?.acceptedCount ?? 0 }) },
                { value: 'suggested', label: t('suggestedOption', { count: (suggested.data?.acceptedCount ?? 0) + (suggested.data?.suggestedCount ?? 0) }), disabled: !suggested.data?.suggestedCount },
              ]}
            />
            <div className="rounded-lg border border-border bg-surface-sunken px-4 py-3" aria-live="polite">
              <div className="font-display text-2xl tabular-nums text-fg" data-testid="redline-count">{t('trackedChanges', { count: p.trackedChanges })}</div>
              <p className="mt-0.5 text-fg-muted">
                {include === 'accepted'
                  ? t('acceptedSummary', { accepted: p.acceptedCount, open: p.suggestedCount, rejected: p.rejectedCount })
                  : t('suggestedSummary', { accepted: p.acceptedCount, open: p.suggestedCount })}
              </p>
            </div>
            {p.unplaced.length > 0 && (
              <Notice tone="warning" title={t('unplacedTitle', { count: p.unplaced.length })}>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {p.unplaced.map((u, i) => <li key={u.findingId ?? i}><span className="text-fg">{u.ruleTitle}</span> — {reason(u.reason)}</li>)}
                </ul>
              </Notice>
            )}
            {empty && (
              <Notice tone="critical" title={t('emptyTitle')}>
                <p>{p.acceptedCount ? t('emptyUnplaced') : t('emptyNothingAccepted')}</p>
                <div className="mt-2 flex items-start gap-2">
                  <Checkbox id="redline-confirm-empty" checked={confirmEmpty} onCheckedChange={(v) => setConfirmEmpty(v === true)} className="mt-0.5" />
                  <Label htmlFor="redline-confirm-empty" className="font-normal text-fg">{t('confirmEmpty')}</Label>
                </div>
              </Notice>
            )}
            {p.needsConversion && <p className="text-xs text-fg-subtle">{t('conversionNote', { format: (p.originalFormat ?? 'pdf').toUpperCase() })}</p>}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
          <Button
            type="button" loading={busy} disabled={!p || (empty && !confirmEmpty)}
            onClick={() => onExport({ include, allowEmpty: empty && confirmEmpty })}
          >
            {!busy && <Download className="h-4 w-4" />}{empty ? t('exportClean') : t('export', { count: p?.trackedChanges ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
