'use client';
// Phase 7 — D3: where the clause sits on the rule's ladder, and a per-rule follow-up (change the position, re-run).
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { RotateCw } from 'lucide-react';
import { toast } from 'sonner';
import type { ContractFindingDTO, ContractReviewP7DTO, FindingP7Detail, MatchedPosition, RuleTargetKind } from '@edura/shared';
import { Badge, Button, Field, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from '../shared';

export function MatchedBadge({ matched }: { matched: MatchedPosition | null | undefined }) {
  const t = useTranslations('playbookP7');
  if (!matched) return null;
  const tone = matched.kind === 'standard' || matched.kind === 'absent_ok' ? 'positive'
    : matched.kind === 'fallback' ? 'caution' : matched.kind === 'missing' ? 'neutral' : 'negative';
  return <Badge variant="dot" tone={tone}>{t(`matched.${matched.kind}`, { n: (matched.fallbackIndex ?? 0) + 1 })}</Badge>;
}

export function FollowUpPanel({ contractId, finding, detail, rule, canEdit, onStarted }: {
  contractId: string; finding: ContractFindingDTO; detail: FindingP7Detail | undefined;
  rule: ContractReviewP7DTO['rules'][string] | undefined; canEdit: boolean; onStarted: () => void;
}) {
  const t = useTranslations('playbookP7');
  const [target, setTarget] = useState<string>('standard');
  const [custom, setCustom] = useState('');
  const [instruction, setInstruction] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const tg = detail?.target;
    setTarget(tg ? (tg.kind === 'fallback' ? `fallback:${tg.fallbackIndex ?? 0}` : tg.kind) : 'standard');
    setCustom(tg?.kind === 'custom' ? tg.text : '');
    setInstruction(detail?.instruction ?? '');
    setOpen(false);
  }, [finding.id, detail?.target, detail?.instruction]);

  const rerun = useMutation({
    mutationFn: () => {
      const [kind, idx] = target.split(':') as [RuleTargetKind, string | undefined];
      return api.post<{ pending: number }>(`/contracts/${contractId}/p7/findings/${finding.id}/follow-up`, {
        target: kind, ...(kind === 'fallback' ? { fallbackIndex: Number(idx) } : {}), ...(kind === 'custom' ? { customPosition: custom } : {}),
        ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
      });
    },
    onSuccess: () => { toast.success(t('followUp.started')); setOpen(false); onStarted(); },
    onError: (e) => toast.error(errText(e, t('followUp.failed'))),
  });

  const busy = finding.status === 'pending' || finding.status === 'running';
  return (
    <section className="rounded-lg border border-border bg-surface-raised px-4 py-2.5">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
          <span className="eyebrow">{t('followUp.position')}</span>
          <MatchedBadge matched={detail?.matched} />
          {detail?.target && detail.target.kind !== 'standard' && (
            <Badge variant="outline">{detail.target.kind === 'fallback' ? t('followUp.againstFallback', { n: (detail.target.fallbackIndex ?? 0) + 1 }) : t('followUp.againstCustom')}</Badge>
          )}
          {!!detail?.agreedChanges && <Badge variant="outline">{t('followUp.agreed', { n: detail.agreedChanges })}</Badge>}
          {detail?.mode === 'redline_only' && <Badge variant="outline">{t('review.modes.redline_only.title')}</Badge>}
        </div>
        {canEdit && !busy && <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)}>{open ? t('common.close') : t('followUp.open')}</Button>}
      </div>
      {open && rule && (
        <form method="post" className="mt-2 space-y-3 border-t border-border pb-1.5 pt-3" onSubmit={(e) => { e.preventDefault(); rerun.mutate(); }}>
          <Field label={t('followUp.target')} htmlFor={`fu-t-${finding.id}`}>
            <Select id={`fu-t-${finding.id}`} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="standard">{t('followUp.standard')}: {rule.standardPosition.slice(0, 90)}</option>
              {rule.fallbacks.map((f, i) => <option key={i} value={`fallback:${i}`}>{t('followUp.fallback', { n: i + 1 })}: {f.position.slice(0, 90)}</option>)}
              <option value="custom">{t('followUp.custom')}</option>
            </Select>
          </Field>
          {target.startsWith('fallback:') && rule.fallbacks[Number(target.split(':')[1])]?.note && (
            <p className="text-xs text-fg-muted"><span className="font-medium text-caution">{t('followUp.when')}</span>: {rule.fallbacks[Number(target.split(':')[1])]!.note}</p>
          )}
          {target === 'custom' && (
            <Textarea aria-label={t('followUp.custom')} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t('followUp.customPlaceholder')} className="min-h-16" />
          )}
          <Textarea aria-label={t('followUp.instruction')} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t('followUp.instructionPlaceholder')} className="min-h-12" />
          <div className="flex justify-end">
            <Button size="sm" type="submit" loading={rerun.isPending} disabled={target === 'custom' && !custom.trim()}>
              {!rerun.isPending && <RotateCw className="h-3.5 w-3.5" />}{t('followUp.rerun')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
