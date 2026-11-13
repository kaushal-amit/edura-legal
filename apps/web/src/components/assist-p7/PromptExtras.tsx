'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ChevronDown, Cpu, Filter, PenLine, ShieldAlert, X } from 'lucide-react';
import type {
  AssistTurnOptions, GlobalSearchDTO, KnowledgeSourceId, QueryContext,
} from '@edura/shared';
import { api } from '@/lib/api';
import { markWebNoticeSeen, useAssistConfig, useSourceFilters, useWritingStyles, webNoticeSeen } from '@/lib/assist-p7';
import { useMe, useProjects, useSources } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import {
  Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger,
} from '@/components/ui';
import { SourceFiltersDialog } from './SourceFiltersDialog';

/** Phase 7 — A: per-prompt Assist options (writing style, model, saved filter choice, help mode). */
export function useAssistOptions() {
  const [styleId, setStyleId] = useState<string | null>(null);
  const [model, setModel] = useState<string>('auto');
  const [help, setHelp] = useState(false);
  /** Explicit filter choice per source: id, or null for "no filter". Missing = the default. */
  const [sourceFilters, setSourceFilters] = useState<Partial<Record<KnowledgeSourceId, string | null>>>({});
  const cfg = useAssistConfig();
  const f = cfg.data?.features;

  const toOptions = useCallback((): AssistTurnOptions | undefined => {
    const o: AssistTurnOptions = {};
    if (styleId && f?.writing_styles) o.styleId = styleId;
    if (model !== 'auto' && f?.model_picker) o.model = model;
    if (help && f?.help) o.help = true;
    if (Object.keys(sourceFilters).length && f?.source_filters) o.sourceFilters = sourceFilters;
    return Object.keys(o).length ? o : undefined;
  }, [styleId, model, help, sourceFilters, f]);

  return { styleId, setStyleId, model, setModel, help, setHelp, sourceFilters, setSourceFilters, toOptions, features: f, config: cfg.data };
}
export type AssistOptionsState = ReturnType<typeof useAssistOptions>;

const toolCls = 'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-surface-2 data-[state=open]:text-fg';

// ── A4 Writing style menu ───────────────────────────────
/** Phase 9: `row` renders the trigger as a full-width row (label always visible) for the composer settings popover. */
const rowCls = 'h-8 w-full justify-between border border-border bg-surface px-2.5 text-ui text-fg hover:border-border-strong hover:bg-surface';
export function StyleMenu({ o, row }: { o: AssistOptionsState; row?: boolean }) {
  const t = useTranslations('assistP7.styles');
  const [open, setOpen] = useState(false);
  const styles = useWritingStyles(Boolean(o.features?.writing_styles) && (open || Boolean(o.styleId)));
  if (!o.features?.writing_styles) return null;
  const current = styles.data?.find((s) => s.id === o.styleId);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger asChild>
        <button type="button" className={cn(toolCls, row && rowCls, o.styleId && 'text-accent')} aria-label={t('menu')}>
          {!row && <PenLine className="h-3.5 w-3.5" />}
          <span className={cn('truncate', row ? 'min-w-0 flex-1 text-left' : 'hidden max-w-[120px] @[34rem]:inline')}>{current?.name ?? (row ? t('none') : t('menu'))}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="w-64">
        <MenuLabel>{t('menu')}</MenuLabel>
        <MenuRadioGroup value={o.styleId ?? 'none'} onValueChange={(v) => o.setStyleId(v === 'none' ? null : v)}>
          <MenuRadioItem value="none">{t('none')}</MenuRadioItem>
          {styles.data?.map((s) => (
            <MenuRadioItem key={s.id} value={s.id}>
              <span className="flex flex-col">
                <span className="truncate">{s.name}</span>
                <span className="text-[11px] text-fg-subtle">{s.scope === 'workspace' ? t('workspace') : t('personal')}</span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {styles.isLoading && <p className="px-2 py-1 text-xs text-fg-subtle">{t('loading')}</p>}
        <MenuSeparator />
        <MenuItem asChild><Link href="/assist/styles">{t('manage')}</Link></MenuItem>
      </MenuContent>
    </Menu>
  );
}

// ── A5 Model picker ─────────────────────────────────────
export function ModelMenu({ o, row }: { o: AssistOptionsState; row?: boolean }) {
  const t = useTranslations('assistP7.models');
  const models = o.config?.models ?? [];
  const current = models.find((m) => m.id === o.model);
  const bedrock = useMe().data?.llmProvider === 'bedrock';
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" className={cn(toolCls, row && rowCls)} aria-label={t('menu')}>
          {!row && <Cpu className="h-3.5 w-3.5" />}
          <span className={cn('truncate', row ? 'min-w-0 flex-1 text-left' : 'hidden max-w-[140px] @[34rem]:inline')}>{current ? current.label.split(' · ')[0] : t('auto')}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="w-72">
        <MenuLabel>{t('menu')}</MenuLabel>
        {bedrock && <p className="px-2 pb-1 text-[11px] text-fg-subtle">{t('viaBedrock')}</p>}
        <MenuRadioGroup value={o.model} onValueChange={o.setModel}>
          <MenuRadioItem value="auto">
            <span className="flex flex-col"><span>{t('auto')}</span><span className="text-[11px] text-fg-subtle">{t('autoHint')}</span></span>
          </MenuRadioItem>
          {models.map((m) => (
            <MenuRadioItem key={m.id} value={m.id} disabled={!m.allowed}>
              <span className="flex flex-col">
                <span>{m.label}</span>
                <span className="text-[11px] text-fg-subtle">{m.allowed ? m.id : t('notAllowed')}</span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

// ── A3 Saved filter chips (one per selected source that has filters) ──
export function FilterChips({ o, context }: { o: AssistOptionsState; context: QueryContext }) {
  const t = useTranslations('assistP7.filters');
  const on = Boolean(o.features?.source_filters) && context.sources.length > 0;
  const filters = useSourceFilters(on);
  const sources = useSources(on);
  const [manage, setManage] = useState<KnowledgeSourceId | null>(null);
  if (!on) return null;
  return (
    <>
      <div className="flex flex-wrap gap-1.5 px-3 pb-1">
        {context.sources.map((sid) => {
          const mine = filters.data?.filter((f) => f.sourceId === sid) ?? [];
          const chosen = o.sourceFilters[sid];
          const active = chosen === null ? null : chosen ? mine.find((f) => f.id === chosen) : mine.find((f) => f.isDefault);
          const sourceName = sources.data?.find((s) => s.id === sid)?.name ?? sid;
          return (
            <Menu key={sid}>
              <MenuTrigger asChild>
                <button type="button" className={cn('inline-flex max-w-[260px] items-center gap-1 rounded-md border border-dashed py-0.5 pl-1.5 pr-1 text-xs', active ? 'border-accent/50 text-accent' : 'border-border text-fg-subtle')}>
                  <Filter className="h-3 w-3 shrink-0" />
                  <span className="truncate">{active ? t('chipActive', { source: sourceName, name: active.name }) : t('chipNone', { source: sourceName })}</span>
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
                </button>
              </MenuTrigger>
              <MenuContent align="start" className="w-64">
                <MenuLabel>{t('for', { source: sourceName })}</MenuLabel>
                <MenuRadioGroup
                  value={chosen === undefined ? 'default' : chosen === null ? 'none' : chosen}
                  onValueChange={(v) => o.setSourceFilters((m) => {
                    const next = { ...m };
                    if (v === 'default') delete next[sid]; else next[sid] = v === 'none' ? null : v;
                    return next;
                  })}
                >
                  <MenuRadioItem value="default">{t('useDefault')}</MenuRadioItem>
                  <MenuRadioItem value="none">{t('noFilter')}</MenuRadioItem>
                  {mine.map((f) => <MenuRadioItem key={f.id} value={f.id}>{f.name}{f.isDefault ? ` · ${t('default')}` : ''}</MenuRadioItem>)}
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuItem onSelect={() => setManage(sid)}>{t('manage')}</MenuItem>
              </MenuContent>
            </Menu>
          );
        })}
      </div>
      {manage && <SourceFiltersDialog sourceId={manage} onClose={() => setManage(null)} />}
    </>
  );
}

// ── A6 One-time web search notice ───────────────────────
export function WebSearchNotice({ o, context }: { o: AssistOptionsState; context: QueryContext }) {
  const t = useTranslations('assistP7.webNotice');
  const wants = context.sources.includes('web') && (o.config?.settings.webSearchNotice ?? false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (wants && !webNoticeSeen()) { setVisible(true); markWebNoticeSeen(); }
  }, [wants]);
  if (!visible || !context.sources.includes('web')) return null;
  return (
    <div role="status" className="mx-3 mb-1.5 flex items-start gap-2 rounded-md border border-caution/40 bg-caution-soft px-2.5 py-1.5 text-xs text-caution">
      <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0" />
      <span className="flex-1">{t('body')}</span>
      <button type="button" aria-label={t('dismiss')} onClick={() => setVisible(false)} className="rounded p-0.5 hover:bg-caution/10"><X className="h-3 w-3" /></button>
    </div>
  );
}

// ── A2 @-mention items for projects, files and knowledge sources ──
export type ContextMention =
  | { kind: 'project'; id: string; name: string; sub: string | null }
  | { kind: 'file'; id: string; name: string; sub: string | null }
  | { kind: 'source'; id: KnowledgeSourceId; name: string; sub: string | null }
  | { kind: 'grid'; id: string; name: string; sub: string | null }; // Phase 8 — G: review tables

export function useContextMentionItems(query: string | null, enabled: boolean): ContextMention[] {
  const on = enabled && query !== null;
  const sources = useSources(on);
  const projects = useProjects(on);
  const q = (query ?? '').toLowerCase();
  const files = useQuery({
    queryKey: ['mention-files', q],
    queryFn: () => api.get<GlobalSearchDTO>(`/search?types=file,grid&limit=6&q=${encodeURIComponent(q)}`), // Phase 8 — G: + grids
    enabled: on && q.length >= 2,
    staleTime: 15_000,
  });
  return useMemo(() => {
    if (!on) return [];
    const match = (s: string) => !q || s.toLowerCase().includes(q);
    const src: ContextMention[] = (sources.data ?? []).filter((s) => s.enabled && s.configured && (match(s.name) || match(s.id)))
      .slice(0, 4).map((s) => ({ kind: 'source', id: s.id, name: s.name, sub: s.jurisdiction }));
    const proj: ContextMention[] = (projects.data ?? []).filter((p) => match(p.name)).slice(0, 4)
      .map((p) => ({ kind: 'project', id: p.id, name: p.name, sub: null }));
    const fil: ContextMention[] = (files.data?.groups.find((g) => g.type === 'file')?.items ?? [])
      .map((f) => ({ kind: 'file', id: f.id, name: f.title, sub: f.subtitle }));
    const grd: ContextMention[] = (files.data?.groups.find((g) => g.type === 'grid')?.items ?? []).slice(0, 4)
      .map((g) => ({ kind: 'grid', id: g.id, name: g.title, sub: g.subtitle })); // Phase 8 — G
    return [...proj, ...grd, ...fil, ...src];
  }, [on, q, sources.data, projects.data, files.data]);
}
