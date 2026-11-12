'use client';
// Phase 7 — D7: alternative wordings per edit, compared side by side, applied as tracked changes.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Check, Columns3, Search } from 'lucide-react';
import { toast } from 'sonner';
import type { AddinAlternativeSuggestionDTO, AddinAlternativesDTO, PlaybookDTO } from '@edura/shared';
import { cn } from '@/lib/utils';
import { Badge, Button, Select, Textarea } from '@/components/ui';
import { addinApi, addinErrorMessage } from './api';
import { DiffPreview, Notice, SectionTitle } from './ui';
import { ContextPicker, contextFields, useAddinContext } from './p8-context'; // Phase 8 — W
import { applyWordEdit, readWordText, selectQuoteInWord, wordCapabilities } from './word-host';

type Row = { status: 'pending' | 'applying' | 'applied' | 'failed'; chosen?: number; message?: string };

export function AlternativesTab() {
  const t = useTranslations('playbookP7');
  const caps = useMemo(() => wordCapabilities(), []);
  const playbooks = useQuery({ queryKey: ['addin', 'playbooks'], queryFn: () => addinApi.get<PlaybookDTO[]>('/playbooks') });
  const [scope, setScope] = useState<'selection' | 'document'>('selection');
  const [instruction, setInstruction] = useState('');
  const [playbookId, setPlaybookId] = useState('');
  const [count, setCount] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ scope: 'selection' | 'document'; items: AddinAlternativeSuggestionDTO[]; dropped: number } | null>(null);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [ctx, setCtx] = useAddinContext('word'); // Phase 8 — W

  async function suggest() {
    setError(null); setBusy(true);
    try {
      const text = await readWordText(scope);
      if (!text.trim()) { setError(scope === 'selection' ? t('word.selectFirst') : t('word.empty')); return; }
      const r = await addinApi.post<AddinAlternativesDTO>('/addin/word/alternatives', { text, scope, instruction, count, playbookId: playbookId || null, ...contextFields(ctx) });
      setResult({ scope, items: r.suggestions, dropped: r.dropped }); setRows({});
      if (!r.suggestions.length) toast.message(t('word.noChanges'));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function apply(s: AddinAlternativeSuggestionDTO, i: number) {
    const alt = s.alternatives[i]!;
    setRows((m) => ({ ...m, [s.id]: { status: 'applying', chosen: i } }));
    const r = await applyWordEdit({ original: s.original, replacement: alt.replacement, occurrence: s.occurrence, preferSelection: result?.scope === 'selection' });
    setRows((m) => ({
      ...m,
      [s.id]: r.ok ? { status: 'applied', chosen: i, message: r.tracked ? undefined : t('word.untracked') } : { status: 'failed', chosen: i, message: r.reason },
    }));
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      {!caps.tracking && <Notice tone="warn">{t('word.noTracking')}</Notice>}
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void suggest(); }}>
        <fieldset className="flex gap-1 rounded-md bg-surface-2 p-0.5 text-xs" aria-label={t('word.scope')}>
          {(['selection', 'document'] as const).map((s) => (
            <label key={s} className={cn('flex-1 cursor-pointer rounded px-2 py-1 text-center font-medium', scope === s ? 'bg-surface text-fg shadow-card' : 'text-fg-muted')}>
              <input type="radio" name="alt-scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="sr-only" />
              {t(`word.scopes.${s}`)}
            </label>
          ))}
        </fieldset>
        <Textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t('word.instructionPlaceholder')} aria-label={t('word.instruction')} className="min-h-20 text-[13px]" />
        <div className="flex gap-2">
          <Select value={playbookId} onChange={(e) => setPlaybookId(e.target.value)} aria-label={t('word.playbook')} className="h-8 flex-1 text-xs">
            <option value="">{t('word.noPlaybook')}</option>
            {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Select value={String(count)} onChange={(e) => setCount(Number(e.target.value))} aria-label={t('word.options')} className="h-8 w-28 text-xs">
            <option value="2">{t('word.optionsN', { n: 2 })}</option>
            <option value="3">{t('word.optionsN', { n: 3 })}</option>
          </Select>
        </div>
        <ContextPicker value={ctx} onChange={setCtx} />
        <Button type="submit" loading={busy} disabled={!instruction.trim()}><Columns3 className="h-4 w-4" />{t('word.suggestAlternatives')}</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
      {result && (
        <section aria-label={t('word.alternatives')}>
          <SectionTitle>{t('word.editsN', { n: result.items.length })}</SectionTitle>
          {result.dropped > 0 && <p className="mb-2 text-[11.5px] text-fg-subtle">{t('word.dropped', { n: result.dropped })}</p>}
          <ol className="flex flex-col gap-3">
            {result.items.map((s, idx) => {
              const row = rows[s.id] ?? { status: 'pending' as const };
              return (
                <li key={s.id} className={cn('rounded-lg border bg-surface p-2.5', row.status === 'applied' ? 'border-positive/40' : 'border-border')}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-fg-subtle">#{idx + 1}</span>
                    <Button size="sm" variant="ghost" onClick={async () => { if (!(await selectQuoteInWord(s.original).catch(() => false))) toast.error(t('word.notFound')); }}>
                      <Search className="h-3.5 w-3.5" />{t('word.find')}
                    </Button>
                  </div>
                  <p className="mb-2 line-clamp-3 rounded bg-surface-2 px-2 py-1 font-serif text-[12px] text-fg-muted">{s.original}</p>
                  <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${s.alternatives.length}, minmax(0, 1fr))` }}>
                    {s.alternatives.map((a, i) => {
                      const chosen = row.chosen === i;
                      return (
                        <div key={i} className={cn('flex min-w-0 flex-col rounded-md border p-2', chosen && row.status === 'applied' ? 'border-positive' : 'border-border')}>
                          <div className="mb-1 flex items-center justify-between gap-1">
                            <Badge tone="accent">{a.label}</Badge>
                            {chosen && row.status === 'applied' && <Check className="h-3.5 w-3.5 text-positive" aria-label={t('word.applied')} />}
                          </div>
                          <DiffPreview original={s.original} replacement={a.replacement} className="flex-1 text-[12px]" />
                          {a.rationale && <p className="mt-1 text-[11px] leading-snug text-fg-muted">{a.rationale}</p>}
                          {row.status !== 'applied' && (
                            <Button size="sm" className="mt-2" variant={i === 0 ? 'primary' : 'secondary'} loading={row.status === 'applying' && chosen} onClick={() => void apply(s, i)}>
                              {t('word.useThis')}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {row.message && <p className={cn('mt-1.5 text-[11.5px]', row.status === 'failed' ? 'text-negative' : 'text-caution')}>{row.message}</p>}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
