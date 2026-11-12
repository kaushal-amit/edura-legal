'use client';
// Phase 7 — D2: editing a rule's ladder: ordered fallbacks (with when-to-offer notes), unacceptable deviations
// (with reasons), whether the clause may be absent, and the source clauses it was drafted from.
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, Plus, Quote, Trash2 } from 'lucide-react';
import type { RuleFallback, RuleSourceCitation, RuleUnacceptable } from '@edura/shared';
import { Button, Input, Switch } from '@/components/ui';

function move<T>(xs: T[], i: number, d: -1 | 1): T[] {
  const j = i + d;
  if (j < 0 || j >= xs.length) return xs;
  const n = [...xs]; [n[i], n[j]] = [n[j]!, n[i]!]; return n;
}

export function FallbackList({ value, onChange, disabled, idPrefix }: { value: RuleFallback[]; onChange: (v: RuleFallback[]) => void; disabled?: boolean; idPrefix: string }) {
  const t = useTranslations('playbookP7');
  return (
    <div>
      <div className="mb-1.5 flex min-h-7 items-center justify-between">
        <span className="text-xs font-medium text-fg">{t('rules.fallbacks')}</span>
        {!disabled && <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...value, { position: '', note: '' }])}><Plus className="h-3.5 w-3.5" />{t('rules.addFallback')}</Button>}
      </div>
      {!value.length && <p className="text-xs text-fg-subtle">{t('rules.noFallbacks')}</p>}
      <ol className="space-y-1.5">
        {value.map((f, i) => (
          <li key={i} className="flex items-start gap-1.5">
            <span className="mt-2 w-5 text-xs tabular-nums text-fg-subtle">{i + 1}.</span>
            <div className="grid flex-1 grid-cols-1 gap-1.5 md:grid-cols-[2fr_1fr]">
              <Input id={`${idPrefix}-fb-${i}`} aria-label={t('rules.fallbackN', { n: i + 1 })} disabled={disabled} value={f.position} placeholder={t('rules.fallbackPlaceholder')}
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, position: e.target.value } : x)))} />
              <Input aria-label={t('rules.when')} disabled={disabled} value={f.note} placeholder={t('rules.whenPlaceholder')}
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
            </div>
            {!disabled && (
              <div className="flex">
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('rules.moveUp')} disabled={i === 0} onClick={() => onChange(move(value, i, -1))}><ArrowUp className="h-3.5 w-3.5" /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('rules.moveDown')} disabled={i === value.length - 1} onClick={() => onChange(move(value, i, 1))}><ArrowDown className="h-3.5 w-3.5" /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('rules.remove')} onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function UnacceptableList({ value, onChange, disabled }: { value: RuleUnacceptable[]; onChange: (v: RuleUnacceptable[]) => void; disabled?: boolean }) {
  const t = useTranslations('playbookP7');
  return (
    <div>
      <div className="mb-1.5 flex min-h-7 items-center justify-between">
        <span className="text-xs font-medium text-fg">{t('rules.unacceptable')}</span>
        {!disabled && <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...value, { deviation: '', reason: '' }])}><Plus className="h-3.5 w-3.5" />{t('rules.addUnacceptable')}</Button>}
      </div>
      {!value.length && <p className="text-xs text-fg-subtle">{t('rules.noUnacceptable')}</p>}
      <ul className="space-y-1.5">
        {value.map((u, i) => (
          <li key={i} className="flex items-start gap-1.5">
            <div className="grid flex-1 grid-cols-1 gap-1.5 md:grid-cols-[2fr_1fr]">
              <Input aria-label={t('rules.deviationN', { n: i + 1 })} disabled={disabled} value={u.deviation} placeholder={t('rules.deviationPlaceholder')}
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, deviation: e.target.value } : x)))} />
              <Input aria-label={t('rules.reason')} disabled={disabled} value={u.reason} placeholder={t('rules.reasonPlaceholder')}
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)))} />
            </div>
            {!disabled && <Button type="button" variant="ghost" size="icon-sm" aria-label={t('rules.remove')} onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AbsenceSwitch({ value, onChange, disabled }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const t = useTranslations('playbookP7');
  return (
    <label className="flex items-center gap-2.5 text-ui text-fg-muted">
      <Switch checked={value} disabled={disabled} onCheckedChange={onChange} aria-label={t('rules.absence')} />
      {t('rules.absence')}
    </label>
  );
}

export function SourceQuotes({ sources }: { sources: RuleSourceCitation[] }) {
  const t = useTranslations('playbookP7');
  if (!sources.length) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-fg">{t('rules.sources')}</div>
      <ul className="space-y-1.5">
        {sources.map((s, i) => (
          <li key={i} className="rounded-r-md border-l-2 border-accent/60 bg-surface py-2 pl-3 pr-3 text-xs">
            <div className="mb-0.5 flex items-center gap-1 font-medium text-fg-muted"><Quote className="h-3 w-3" />{s.fileName}</div>
            <p className="line-clamp-4 whitespace-pre-wrap font-serif text-ui leading-relaxed text-fg">{s.quote}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
