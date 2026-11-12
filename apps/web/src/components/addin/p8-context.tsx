'use client';
// Phase 8 — W: the context an add-in prompt can carry (Vault projects, knowledge sources, writing style, model), remembered per
// host in this browser, and the "what was applied" line shown under results.
import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Layers } from 'lucide-react';
import {
  MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY,
  type AddinAppliedContextDTO, type AssistConfigDTO, type KnowledgeSourceId, type WritingStyleDTO,
} from '@edura/shared';
import { cn } from '@/lib/utils';
import { Select } from '@/components/ui';
import { addinApi, useAddinAuth } from './api';
import { useAddinProjects } from './ui';

export interface AddinContextValue {
  projectIds: string[];
  sources: KnowledgeSourceId[];
  styleId: string | null;
  /** null = Auto. */
  model: string | null;
}

const EMPTY: AddinContextValue = { projectIds: [], sources: [], styleId: null, model: null };
const KEY = (host: string) => `edura-addin-context:${host}`;

const SOURCE_LABELS: Record<KnowledgeSourceId, string> = {
  edgar: 'SEC EDGAR', eurlex: 'EUR-Lex', courtlistener: 'CourtListener', ecfr: 'eCFR', uk_legislation: 'UK legislation', web: 'Web search',
};

function load(host: string): AddinContextValue {
  try {
    const raw = window.localStorage.getItem(KEY(host));
    if (!raw) return EMPTY;
    const v = JSON.parse(raw) as Partial<AddinContextValue>;
    return {
      projectIds: Array.isArray(v.projectIds) ? v.projectIds.slice(0, MAX_PROJECTS_PER_QUERY) : [],
      sources: Array.isArray(v.sources) ? v.sources.slice(0, MAX_KNOWLEDGE_SOURCES_PER_QUERY) : [],
      styleId: typeof v.styleId === 'string' ? v.styleId : null,
      model: typeof v.model === 'string' ? v.model : null,
    };
  } catch {
    return EMPTY;
  }
}

/** The chosen context, remembered per host. */
export function useAddinContext(host: 'word' | 'outlook'): [AddinContextValue, (patch: Partial<AddinContextValue>) => void] {
  const [value, setValue] = useState<AddinContextValue>(EMPTY);
  useEffect(() => { setValue(load(host)); }, [host]);
  const update = useCallback((patch: Partial<AddinContextValue>) => {
    setValue((prev) => {
      const next = { ...prev, ...patch };
      try { window.localStorage.setItem(KEY(host), JSON.stringify(next)); } catch { /* storage unavailable */ }
      return next;
    });
  }, [host]);
  return [value, update];
}

/** Request fields for the add-in endpoints (nulls omitted). */
export function contextFields(c: AddinContextValue): { projectIds: string[]; sources: KnowledgeSourceId[]; styleId?: string; model?: string } {
  return { projectIds: c.projectIds, sources: c.sources, ...(c.styleId ? { styleId: c.styleId } : {}), ...(c.model ? { model: c.model } : {}) };
}

/** Workspace feature flags and the model catalogue (the same config Assist's pickers use). */
function useAssistConfig() {
  return useQuery({ queryKey: ['addin', 'assist-config'], queryFn: () => addinApi.get<AssistConfigDTO>('/assist-p7/config'), staleTime: 60_000, retry: false });
}

export function ContextPicker({ value, onChange, className, hideProjects = false }: { value: AddinContextValue; onChange(patch: Partial<AddinContextValue>): void; className?: string; hideProjects?: boolean }) {
  const t = useTranslations('addinP8');
  const me = useAddinAuth((s) => s.me);
  const projects = useAddinProjects(false);
  const config = useAssistConfig();
  const styleOn = config.data?.features.writing_styles ?? false;
  const modelOn = config.data?.features.model_picker ?? false;
  const styles = useQuery({
    queryKey: ['addin', 'writing-styles'], enabled: styleOn, staleTime: 60_000, retry: false,
    queryFn: () => addinApi.get<WritingStyleDTO[]>('/assist-p7/writing-styles'),
  });
  const models = (config.data?.models ?? []).filter((m) => m.allowed);
  const enabledSources = (me?.settings.enabledSources ?? []) as KnowledgeSourceId[];

  // Forget remembered choices that no longer exist (a deleted style, a project the user lost access to).
  useEffect(() => {
    if (value.styleId && styles.data && !styles.data.some((s) => s.id === value.styleId)) onChange({ styleId: null });
    if (value.model && config.data && !models.some((m) => m.id === value.model)) onChange({ model: null });
    if (value.projectIds.length && projects.data) {
      const keep = value.projectIds.filter((id) => projects.data!.some((p) => p.id === id));
      if (keep.length !== value.projectIds.length) onChange({ projectIds: keep });
    }
  }, [styles.data, config.data, projects.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleProject = (id: string) => onChange({
    projectIds: value.projectIds.includes(id) ? value.projectIds.filter((x) => x !== id) : value.projectIds.length >= MAX_PROJECTS_PER_QUERY ? value.projectIds : [...value.projectIds, id],
  });
  const toggleSource = (id: KnowledgeSourceId) => onChange({
    sources: value.sources.includes(id) ? value.sources.filter((x) => x !== id) : value.sources.length >= MAX_KNOWLEDGE_SOURCES_PER_QUERY ? value.sources : [...value.sources, id],
  });

  const summary = [
    value.projectIds.length ? t('context.projects', { count: value.projectIds.length }) : null,
    value.sources.length ? t('context.sources', { count: value.sources.length }) : null,
    value.styleId ? t('context.styleOn') : null,
    value.model ? t('context.modelOn') : null,
  ].filter(Boolean).join(' · ');

  return (
    <details className={cn('rounded-md border border-border bg-surface-2/50 text-[12.5px]', className)}>
      <summary className="flex cursor-pointer select-none items-center gap-1.5 px-2.5 py-1.5 font-medium text-fg-muted">
        <Layers className="h-3.5 w-3.5" aria-hidden />{t('context.title')}
        {summary && <span className="min-w-0 truncate font-normal text-fg-subtle">{summary}</span>}
      </summary>
      <div className="flex flex-col gap-2.5 border-t border-border px-2.5 py-2">
        {!hideProjects && <fieldset>
          <legend className="mb-1 text-[11.5px] font-medium text-fg-muted">{t('context.projectsLegend', { max: MAX_PROJECTS_PER_QUERY })}</legend>
          {projects.isLoading && <p className="text-xs text-fg-subtle">{t('context.loading')}</p>}
          {projects.data?.length === 0 && <p className="text-xs text-fg-subtle">{t('context.noProjects')}</p>}
          <div className="flex max-h-24 flex-col gap-0.5 overflow-y-auto">
            {(projects.data ?? []).map((p) => (
              <label key={p.id} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-surface-2">
                <input type="checkbox" className="accent-[var(--accent)]" checked={value.projectIds.includes(p.id)} onChange={() => toggleProject(p.id)}
                  disabled={!value.projectIds.includes(p.id) && value.projectIds.length >= MAX_PROJECTS_PER_QUERY} />
                <span className="min-w-0 truncate">{p.name}</span>
              </label>
            ))}
          </div>
        </fieldset>}
        {enabledSources.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-[11.5px] font-medium text-fg-muted">{t('context.sourcesLegend')}</legend>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5">
              {enabledSources.map((s) => (
                <label key={s} className="flex items-center gap-1.5">
                  <input type="checkbox" className="accent-[var(--accent)]" checked={value.sources.includes(s)} onChange={() => toggleSource(s)}
                    disabled={!value.sources.includes(s) && value.sources.length >= MAX_KNOWLEDGE_SOURCES_PER_QUERY} />
                  {SOURCE_LABELS[s] ?? s}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {styleOn && (
          <label className="flex flex-col gap-1 text-[11.5px] font-medium text-fg-muted">
            {t('context.style')}
            <Select value={value.styleId ?? ''} onChange={(e) => onChange({ styleId: e.target.value || null })} className="h-8 text-xs font-normal">
              <option value="">{t('context.noStyle')}</option>
              {(styles.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.scope === 'workspace' ? ` (${t('context.shared')})` : ''}</option>)}
            </Select>
          </label>
        )}
        {modelOn && models.length > 0 && (
          <label className="flex flex-col gap-1 text-[11.5px] font-medium text-fg-muted">
            {t('context.model')}
            <Select value={value.model ?? ''} onChange={(e) => onChange({ model: e.target.value || null })} className="h-8 text-xs font-normal">
              <option value="">{t('context.auto')}</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </Select>
          </label>
        )}
        <p className="text-[11.5px] text-fg-subtle">{t('context.hint')}</p>
      </div>
    </details>
  );
}

/** One line under a result: what the request was grounded in. */
export function AppliedLine({ applied }: { applied: AddinAppliedContextDTO | null | undefined }) {
  const t = useTranslations('addinP8');
  if (!applied) return null;
  const parts = [
    applied.style ? t('applied.style', { name: applied.style }) : null,
    applied.model ? t('applied.model', { name: applied.model }) : null,
    applied.projects ? t('applied.projects', { count: applied.projects }) : null,
    applied.sources.length ? t('applied.sources', { count: applied.sources.length }) : null,
    applied.memories ? t('applied.memories', { count: applied.memories }) : null,
    applied.organisation ? t('applied.organisation') : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <p className="text-[11.5px] text-fg-subtle" title={applied.passages.length ? applied.passages.join('\n') : undefined}>
      {t('applied.prefix')} {parts.join(' · ')}
    </p>
  );
}
