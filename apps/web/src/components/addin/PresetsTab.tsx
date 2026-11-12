'use client';
// Phase 8 — W: preset actions for the open document or selection: proofread, translate, redact, convert to template and fill
// template. Every result arrives as suggestions that are applied as tracked changes, like an Edit-tab suggestion.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check, CheckCheck, EyeOff, FileText, Languages, Search, SpellCheck, Stamp, Wand2 } from 'lucide-react';
import {
  ADDIN_TRANSLATE_LANGUAGES, DLP_DETECTORS, DLP_DETECTOR_LABELS,
  type AddinPlaceholderDTO, type AddinPreset, type AddinPresetResultDTO, type AddinPresetSuggestionDTO, type AddinTemplatePrefillDTO,
  type AddinTemplateScanDTO, type FileDTO,
} from '@edura/shared';
import { cn } from '@/lib/utils';
import { Badge, Button, Input, Select, Spinner, Textarea } from '@/components/ui';
import { addinApi, addinErrorMessage } from './api';
import { AppliedLine, ContextPicker, contextFields, useAddinContext } from './p8-context';
import { MemoryCard, useEditFeedback } from './p8-memory';
import { DiffPreview, Notice, SectionTitle, useAddinProjects } from './ui';
import { applyWordEdit, readWordText, selectQuoteInWord, wordCapabilities } from './word-host';

type CardState = { status: 'pending' | 'applying' | 'applied' | 'discarded' | 'failed'; message?: string };

const PRESETS: { id: AddinPreset; icon: typeof SpellCheck }[] = [
  { id: 'proofread', icon: SpellCheck },
  { id: 'translate', icon: Languages },
  { id: 'redact', icon: EyeOff },
  { id: 'to_template', icon: Stamp },
  { id: 'fill_template', icon: FileText },
];

export function PresetsTab() {
  const t = useTranslations('addinP8');
  const caps = useMemo(() => wordCapabilities(), []);
  const [ctx, setCtx] = useAddinContext('word');
  const projects = useAddinProjects(false);
  const [preset, setPreset] = useState<AddinPreset>('proofread');
  const [scope, setScope] = useState<'selection' | 'document'>('selection');
  const [language, setLanguage] = useState<string>('French');
  const [entityTypes, setEntityTypes] = useState<string[]>([...DLP_DETECTORS]);
  const [terms, setTerms] = useState('');
  const [extra, setExtra] = useState('');
  const [placeholders, setPlaceholders] = useState<AddinPlaceholderDTO[] | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [fileProject, setFileProject] = useState('');
  const [fileId, setFileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ scope: 'selection' | 'document'; data: AddinPresetResultDTO } | null>(null);
  const [state, setState] = useState<Record<string, CardState>>({});
  const feedback = useEditFeedback('word', extra || t(`presets.${preset}`), preset);

  const projectFiles = useQuery({
    queryKey: ['addin', 'project-files', fileProject], enabled: !!fileProject, retry: false,
    queryFn: () => addinApi.get<FileDTO[]>(`/projects/${fileProject}/files`),
    select: (fs) => fs.filter((f) => f.status === 'ready'),
  });

  const reset = () => { setResult(null); setState({}); setError(null); feedback.reset(); };

  async function readText(): Promise<string | null> {
    const text = await readWordText(scope);
    if (!text.trim()) { setError(scope === 'selection' ? t('selectFirst') : t('empty')); return null; }
    return text;
  }

  async function findPlaceholders() {
    setBusy(true); reset();
    try {
      const text = await readText();
      if (text === null) return;
      const r = await addinApi.post<AddinTemplateScanDTO>('/addin/word/template/scan', { text });
      setPlaceholders(r.placeholders);
      setAnswers((a) => Object.fromEntries(r.placeholders.map((p) => [p.label, a[p.label] ?? ''])));
      if (!r.placeholders.length) setError(t('fill.none'));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function prefill() {
    if (!placeholders?.length || !fileId) return;
    setBusy(true); setError(null);
    try {
      const r = await addinApi.post<AddinTemplatePrefillDTO>('/addin/word/template/prefill', {
        fileId, placeholders: placeholders.map((p) => p.label), ...(ctx.styleId ? { styleId: ctx.styleId } : {}), ...(ctx.model ? { model: ctx.model } : {}),
      });
      setAnswers((a) => ({ ...a, ...r.values }));
      toast.message(t('fill.prefilled', { found: r.found, total: placeholders.length, file: r.fileName }));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    setBusy(true); reset();
    try {
      const text = await readText();
      if (text === null) return;
      const body: Record<string, unknown> = { preset, text, scope, instruction: extra.trim() || null, ...contextFields(ctx) };
      if (preset === 'translate') body.language = language;
      if (preset === 'redact') {
        body.entityTypes = entityTypes;
        body.terms = terms.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
      }
      if (preset === 'fill_template') body.answers = answers;
      const data = await addinApi.post<AddinPresetResultDTO>('/addin/word/preset', body);
      setResult({ scope, data });
      if (!data.suggestions.length) toast.message(preset === 'fill_template' ? t('fill.nothing') : t('noChanges'));
    } catch (e) {
      setError(addinErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function apply(s: AddinPresetSuggestionDTO) {
    setState((m) => ({ ...m, [s.id]: { status: 'applying' } }));
    const r = await applyWordEdit({
      original: s.original, replacement: s.replacement, comment: null, occurrence: s.occurrence, all: s.all, preferSelection: result?.scope === 'selection',
    });
    setState((m) => ({
      ...m,
      [s.id]: r.ok ? { status: 'applied', message: r.tracked ? undefined : t('untracked') } : { status: 'failed', message: r.reason },
    }));
    // Wording edits can show a lasting preference; redactions and template fills are one-off.
    if (r.ok && result && (result.data.preset === 'proofread' || result.data.preset === 'translate' || result.data.preset === 'to_template')) {
      feedback.record({ original: s.original, replacement: s.replacement });
    }
    return r.ok;
  }

  async function applyAll() {
    if (!result) return;
    let ok = 0; let failed = 0;
    for (const s of result.data.suggestions) {
      const st = state[s.id]?.status;
      if (st && st !== 'pending' && st !== 'failed') continue;
      if (await apply(s)) ok++; else failed++;
    }
    if (failed) toast.error(t('appliedSome', { ok, failed }));
    else toast.success(t('appliedAll', { count: ok }));
  }

  const items = result?.data.suggestions ?? [];
  const open = items.filter((s) => !state[s.id] || state[s.id]!.status === 'pending' || state[s.id]!.status === 'failed').length;
  const toggleEntity = (d: string) => setEntityTypes((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]));
  const modelBacked = preset === 'proofread' || preset === 'translate' || preset === 'to_template';
  const canRun = !busy && (preset !== 'redact' || entityTypes.length > 0 || terms.trim().length > 0) && (preset !== 'fill_template' || (placeholders?.length ?? 0) > 0);

  return (
    <div className="flex flex-col gap-3 p-3">
      {!caps.tracking && <Notice tone="warn">{t('noTracking')}</Notice>}
      <div role="radiogroup" aria-label={t('presets.title')} className="grid grid-cols-5 gap-1 rounded-md bg-surface-2 p-0.5 text-[10.5px]">
        {PRESETS.map(({ id, icon: Icon }) => (
          <button key={id} type="button" role="radio" aria-checked={preset === id} onClick={() => { setPreset(id); reset(); }}
            className={cn('flex flex-col items-center gap-0.5 rounded px-1 py-1.5 font-medium leading-tight', preset === id ? 'bg-surface text-fg shadow-card' : 'text-fg-muted hover:text-fg')}>
            <Icon className="h-3.5 w-3.5" aria-hidden />{t(`presets.short.${id}`)}
          </button>
        ))}
      </div>
      <p className="text-[12px] text-fg-muted">{t(`presets.help.${preset}`)}</p>

      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <fieldset className="flex gap-1 rounded-md bg-surface-2 p-0.5 text-xs" aria-label={t('scope')}>
          {(['selection', 'document'] as const).map((s) => (
            <label key={s} className={cn('flex-1 cursor-pointer rounded px-2 py-1 text-center font-medium', scope === s ? 'bg-surface text-fg shadow-card' : 'text-fg-muted')}>
              <input type="radio" name="preset-scope" value={s} checked={scope === s} onChange={() => { setScope(s); setPlaceholders(null); }} className="sr-only" />
              {t(`scopes.${s}`)}
            </label>
          ))}
        </fieldset>

        {preset === 'translate' && (
          <Select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label={t('translate.language')} className="h-8 text-xs">
            {ADDIN_TRANSLATE_LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
          </Select>
        )}

        {preset === 'redact' && (
          <div className="flex flex-col gap-2">
            <fieldset>
              <legend className="mb-1 text-[11.5px] font-medium text-fg-muted">{t('redact.types')}</legend>
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[12px]">
                {DLP_DETECTORS.map((d) => (
                  <label key={d} className="flex items-center gap-1.5">
                    <input type="checkbox" className="accent-[var(--accent)]" checked={entityTypes.includes(d)} onChange={() => toggleEntity(d)} />
                    <span className="truncate">{DLP_DETECTOR_LABELS[d]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <Input value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={t('redact.terms')} aria-label={t('redact.terms')} className="h-8 text-xs" />
          </div>
        )}

        {preset === 'fill_template' && (
          <div className="flex flex-col gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => void findPlaceholders()} loading={busy && !result} className="self-start"><Search className="h-3.5 w-3.5" />{t('fill.find')}</Button>
            {placeholders && placeholders.length > 0 && (
              <>
                <div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface p-2">
                  <p className="text-[11.5px] font-medium text-fg-muted">{t('fill.fromFile')}</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Select value={fileProject} onChange={(e) => { setFileProject(e.target.value); setFileId(''); }} aria-label={t('fill.project')} className="h-8 text-xs">
                      <option value="">{t('fill.project')}</option>
                      {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                    <Select value={fileId} onChange={(e) => setFileId(e.target.value)} aria-label={t('fill.file')} className="h-8 text-xs" disabled={!fileProject || projectFiles.isLoading}>
                      <option value="">{t('fill.file')}</option>
                      {(projectFiles.data ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </Select>
                  </div>
                  <Button type="button" size="sm" variant="secondary" onClick={() => void prefill()} disabled={!fileId || busy} className="self-start">{t('fill.prefill')}</Button>
                </div>
                <ul className="flex flex-col gap-1.5" aria-label={t('fill.answers')}>
                  {placeholders.map((p) => (
                    <li key={p.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-2 text-[12px]">
                      <label htmlFor={`ph-${p.key}`} className="truncate font-medium" title={p.label}>{p.label} <span className="font-normal text-fg-subtle">×{p.count}</span></label>
                      <Input id={`ph-${p.key}`} value={answers[p.label] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [p.label]: e.target.value }))} className="h-7 text-xs" placeholder={t('fill.leaveBlank')} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

        <Textarea value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={t('presets.extra')} aria-label={t('presets.extra')} className="min-h-12 text-[13px]" />
        {modelBacked && <ContextPicker value={ctx} onChange={setCtx} />}
        <Button type="submit" loading={busy && (!!result || preset !== 'fill_template')} disabled={!canRun}><Wand2 className="h-4 w-4" />{t(`presets.run.${preset}`)}</Button>
      </form>

      {error && <Notice tone="error">{error}</Notice>}
      {feedback.suggestion && <MemoryCard suggestion={feedback.suggestion} onDone={feedback.clear} />}

      {result && (
        <section aria-label={t('results')} className="flex flex-col gap-2">
          <SectionTitle action={open > 1 ? <Button size="sm" variant="secondary" onClick={() => void applyAll()}><CheckCheck className="h-3.5 w-3.5" />{t('applyAll')}</Button> : undefined}>
            {t('suggestions', { count: items.length })}
          </SectionTitle>
          <AppliedLine applied={result.data.applied} />
          {result.data.entities && result.data.entities.length > 0 && (
            <p className="flex flex-wrap gap-1 text-[11.5px] text-fg-muted">
              {result.data.entities.map((e) => <Badge key={e.detector}>{e.label}: {e.count}</Badge>)}
            </p>
          )}
          {result.data.placeholders && result.data.placeholders.length > 0 && (
            <p className="flex flex-wrap items-center gap-1 text-[11.5px] text-fg-muted">
              {result.data.preset === 'fill_template' ? t('fill.open') : t('template.placeholders')}
              {result.data.placeholders.filter((p) => result.data.preset === 'to_template' || p.value === null).map((p) => <Badge key={p.key}>[{p.label}]</Badge>)}
            </p>
          )}
          {result.data.dropped > 0 && <p className="text-[11.5px] text-fg-subtle">{t('dropped', { count: result.data.dropped })}</p>}
          <ol className="flex flex-col gap-2">
            {items.map((s, i) => {
              const st = state[s.id] ?? { status: 'pending' as const };
              const done = st.status === 'applied';
              return (
                <li key={s.id} className={cn('rounded-lg border bg-surface p-2.5', done ? 'border-positive/40' : st.status === 'discarded' ? 'border-border opacity-60' : 'border-border')}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-fg-subtle">#{i + 1}{s.label ? ` · ${s.label}` : ''}</span>
                    <span className="flex items-center gap-1">
                      {s.all && (s.count ?? 0) > 1 && <Badge>{t('allOccurrences', { count: s.count ?? 0 })}</Badge>}
                      {done && <Badge tone="positive"><Check className="h-3 w-3" />{t('appliedBadge')}</Badge>}
                      {st.status === 'discarded' && <Badge>{t('discarded')}</Badge>}
                      {st.status === 'failed' && <Badge tone="negative">{t('notApplied')}</Badge>}
                    </span>
                  </div>
                  <DiffPreview original={s.original} replacement={s.replacement} />
                  {s.rationale && <p className="mt-1.5 text-[12px] leading-snug text-fg-muted">{s.rationale}</p>}
                  {st.message && <p className={cn('mt-1.5 text-[11.5px]', st.status === 'failed' ? 'text-negative' : 'text-caution')}>{st.message}</p>}
                  {!done && st.status !== 'discarded' && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Button size="sm" onClick={() => void apply(s)} loading={st.status === 'applying'}>{t('apply')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => void selectQuoteInWord(s.original)}><Search className="h-3.5 w-3.5" />{t('find')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setState((m) => ({ ...m, [s.id]: { status: 'discarded' } }))}>{t('discard')}</Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {busy && <p className="flex items-center gap-1.5 text-xs text-fg-muted"><Spinner className="h-3 w-3" /></p>}
        </section>
      )}
    </div>
  );
}
