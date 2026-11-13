'use client';
// Phase 14 — P3: risk flags in review grids. A rule per column (deterministic or AI-assessed), red / amber cells,
// a worst-level marker per row, a "risky rows only" filter and a row-density setting.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ShieldAlert, Sparkles } from 'lucide-react';
import {
  GRID_RISK_RULE_KINDS, GridRiskRuleSchema,
  type GridColumnDTO, type GridRiskDTO, type GridRiskLevel, type GridRiskRule, type GridRiskRuleKind,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Notice, Select, Textarea } from '@/components/ui';
import { cn } from '@/lib/utils';
import type { GridDensity } from './ReviewGrid';

export const gridRiskKey = (gridId: string) => ['grid-risk', gridId] as const;

/** Risk of a grid, refreshed when answers finish. */
export function useGridRisk(gridId: string, doneCells: number) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: gridRiskKey(gridId), queryFn: () => api.get<GridRiskDTO>(`/grids/${gridId}/risk`), staleTime: 15_000 });
  useEffect(() => { void qc.invalidateQueries({ queryKey: gridRiskKey(gridId) }); }, [qc, gridId, doneCells]);
  return useMemo(() => {
    const d = q.data;
    return {
      data: d,
      cellRisks: new Map((d?.cells ?? []).map((c) => [c.cellId, { level: c.level, reason: c.reason }])),
      rowRisks: new Map<string, GridRiskLevel | null>((d?.rows ?? []).map((r) => [r.rowId, r.level])),
      riskColumns: new Set((d?.rules ?? []).map((r) => r.columnId)),
      riskyRowIds: new Set((d?.rows ?? []).filter((r) => r.level === 'red' || r.level === 'amber').map((r) => r.rowId)),
    };
  }, [q.data]);
}

const DENSITY_KEY = 'edura.grid.density';
/** Row density, remembered per browser. */
export function useGridDensity(): [GridDensity, (d: GridDensity) => void] {
  const [d, setD] = useState<GridDensity>('comfortable');
  useEffect(() => {
    try { const v = localStorage.getItem(DENSITY_KEY); if (v === 'compact' || v === 'comfortable' || v === 'relaxed') setD(v); } catch { /* storage unavailable */ }
  }, []);
  return [d, (v) => { setD(v); try { localStorage.setItem(DENSITY_KEY, v); } catch { /* storage unavailable */ } }];
}

/** Summary chips, the risky-rows filter, density, and the AI assessment button. */
export function GridRiskBar({ gridId, risk, riskOnly, onRiskOnly, density, onDensity, canEdit }: {
  gridId: string; risk: GridRiskDTO | undefined; riskOnly: boolean; onRiskOnly: (v: boolean) => void;
  density: GridDensity; onDensity: (d: GridDensity) => void; canEdit: boolean;
}) {
  const t = useTranslations('gridRiskP14');
  const qc = useQueryClient();
  const assess = useMutation({
    mutationFn: () => api.post<GridRiskDTO & { assessed: number }>(`/grids/${gridId}/risk/assess`, {}),
    onSuccess: (d) => { qc.setQueryData(gridRiskKey(gridId), d); toast.success(t('assessed', { count: d.assessed })); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const hasRules = !!risk?.rules.length;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-xs sm:px-6">
      {hasRules ? (
        <>
          <span className="inline-flex items-center gap-1.5 font-medium text-fg"><ShieldAlert className="h-3.5 w-3.5 text-caution" aria-hidden />{t('summary', { rows: risk!.totals.riskyRows })}</span>
          <Chip level="red" count={risk!.totals.red} label={t('level.red')} />
          <Chip level="amber" count={risk!.totals.amber} label={t('level.amber')} />
          <Button size="sm" variant={riskOnly ? 'secondary' : 'ghost'} aria-pressed={riskOnly} onClick={() => onRiskOnly(!riskOnly)} disabled={!riskOnly && !risk!.totals.riskyRows}>
            {t('riskyOnly')}
          </Button>
          {canEdit && risk!.aiPending > 0 && (
            <Button size="sm" variant="ghost" loading={assess.isPending} onClick={() => assess.mutate()}>
              <Sparkles className="h-3.5 w-3.5" />{t('assess', { count: risk!.aiPending })}
            </Button>
          )}
        </>
      ) : (
        <span className="text-fg-subtle">{canEdit ? t('noRulesEdit') : t('noRules')}</span>
      )}
      <label className="ml-auto flex items-center gap-2 text-fg-muted">
        <span>{t('density.label')}</span>
        <Select className="h-7 w-32 text-xs" value={density} onChange={(e) => onDensity(e.target.value as GridDensity)}>
          {(['compact', 'comfortable', 'relaxed'] as const).map((d) => <option key={d} value={d}>{t(`density.${d}`)}</option>)}
        </Select>
      </label>
    </div>
  );
}

function Chip({ level, count, label }: { level: GridRiskLevel; count: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 tabular-nums">
      <span className={cn('h-1.5 w-1.5 rounded-full', level === 'red' ? 'bg-negative' : 'bg-caution')} aria-hidden />{label} {count}
    </span>
  );
}

const NEEDS_VALUE: GridRiskRuleKind[] = ['equals', 'not_equals', 'contains', 'not_contains'];

/** Set, change or remove a column's risk rule. */
export function RiskRuleDialog({ gridId, column, current, onClose }: {
  gridId: string; column: GridColumnDTO | null; current: GridRiskRule | null; onClose: () => void;
}) {
  const t = useTranslations('gridRiskP14');
  const qc = useQueryClient();
  const [rule, setRule] = useState<GridRiskRule>({ kind: 'equals', value: '', level: 'red' });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (column) { setRule(current ?? { kind: column.type === 'yes_no' ? 'equals' : 'ai', value: column.type === 'yes_no' ? 'No' : '', level: 'red' }); setError(null); }
  }, [column, current]);
  const save = useMutation({
    mutationFn: (r: GridRiskRule | null) => api.put<GridRiskDTO>(`/grids/${gridId}/columns/${column!.id}/risk-rule`, { rule: r }),
    onSuccess: (d) => { qc.setQueryData(gridRiskKey(gridId), d); toast.success(t('saved')); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  const submit = () => {
    const parsed = GridRiskRuleSchema.safeParse(rule);
    if (!parsed.success) { setError(t('invalid')); return; }
    save.mutate(parsed.data as GridRiskRule);
  };
  const set = (patch: Partial<GridRiskRule>) => setRule((r) => ({ ...r, ...patch }));
  return (
    <Dialog open={!!column} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={t('dialogTitle', { column: column?.title ?? '' })} description={t('dialogDescription')} className="w-[min(560px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3">
          <Field label={t('flagWhen')} htmlFor="risk-kind">
            <Select id="risk-kind" value={rule.kind} onChange={(e) => set({ kind: e.target.value as GridRiskRuleKind })}>
              {GRID_RISK_RULE_KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
            </Select>
          </Field>
          {NEEDS_VALUE.includes(rule.kind) && (
            <Field label={t('value')} hint={t('valueHint')} htmlFor="risk-value">
              <Input id="risk-value" value={rule.value ?? ''} maxLength={200} onChange={(e) => set({ value: e.target.value })} />
            </Field>
          )}
          {(rule.kind === 'number_gt' || rule.kind === 'number_lt') && (
            <Field label={t('threshold')} hint={t('thresholdHint')} htmlFor="risk-threshold">
              <Input id="risk-threshold" type="number" inputMode="decimal" value={rule.threshold ?? ''} onChange={(e) => set({ threshold: e.target.value === '' ? undefined : Number(e.target.value) })} />
            </Field>
          )}
          {(rule.kind === 'date_before' || rule.kind === 'date_after') && (
            <Field label={t('date')} htmlFor="risk-date">
              <Input id="risk-date" type="date" value={rule.date ?? ''} onChange={(e) => set({ date: e.target.value || undefined })} />
            </Field>
          )}
          {rule.kind === 'ai' && (
            <Field label={t('instruction')} hint={t('instructionHint')} htmlFor="risk-instruction">
              <Textarea id="risk-instruction" rows={3} maxLength={600} value={rule.instruction ?? ''} onChange={(e) => set({ instruction: e.target.value })} />
            </Field>
          )}
          {rule.kind !== 'ai' && (
            <Field label={t('levelLabel')} htmlFor="risk-level">
              <Select id="risk-level" value={rule.level} onChange={(e) => set({ level: e.target.value as 'red' | 'amber' })}>
                <option value="red">{t('level.red')}</option>
                <option value="amber">{t('level.amber')}</option>
              </Select>
            </Field>
          )}
          {error && <Notice tone="critical">{error}</Notice>}
        </div>
        <DialogFooter>
          {current && <Button variant="ghost" className="mr-auto" disabled={save.isPending} onClick={() => save.mutate(null)}>{t('remove')}</Button>}
          <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
          <Button loading={save.isPending} onClick={submit}>{t('save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
