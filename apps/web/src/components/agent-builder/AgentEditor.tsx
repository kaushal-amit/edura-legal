'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FileText, FolderLock, Globe, ScrollText, X } from 'lucide-react';
import {
  CUSTOM_AGENT_CONFIRM_ACTIONS, CUSTOM_AGENT_HANDLE_RE, CUSTOM_AGENT_MAX_WORKERS, CustomAgentKnowledgeSchema,
  CustomAgentNudgesSchema, CustomAgentParallelSchema, customAgentHandleFrom,
  type CustomAgentConfig, type CustomAgentConfirmAction, type FileDTO, type KnowledgeSourceId,
} from '@edura/shared';
import { Button, Card, Checkbox, Input, Select, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, translateMessage, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage, useProjects, useSources } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { FieldsEditor, fromDrafts, toDraft, type FieldDraft } from './FieldsEditor';
import { usePlaybooks } from './hooks';

export type AgentSavePayload = CustomAgentConfig & { handle?: string; note?: string };

const EMPTY: CustomAgentConfig = {
  name: '', description: '', instructions: '', inputs: [],
  knowledge: { projectIds: [], fileIds: [], sources: [], playbookIds: [] },
  outputTemplate: '## Summary\n\n## Findings\n\n## Recommendations\n',
  nudges: { requiredInputs: [], confirmBefore: [] },
  parallel: { enabled: false, maxWorkers: 3, splitBy: 'document' },
};

/** The builder form: definition, inputs, knowledge, output template, nudges and parallel mode. */
export function AgentEditor({
  initial, initialHandle, readOnly, saving, isNew, onSave,
}: {
  initial: CustomAgentConfig | null; initialHandle?: string; readOnly?: boolean; saving?: boolean; isNew?: boolean;
  onSave: (payload: AgentSavePayload) => void | Promise<void>;
}) {
  const t = useTranslations('agentBuilder.editor');
  const [drafts, setDrafts] = useState<FieldDraft[]>((initial?.inputs ?? []).map(toDraft));
  // One react-hook-form + zod form (limits from CustomAgentConfigSchema): the text settings, knowledge, nudges and
  // parallel mode. The input fields are a structured editor kept in local state and checked on submit.
  const schema = useMemo(() => z.object({
    name: z.string().trim().min(1).max(120),
    handle: z.string().trim().max(40).refine((h) => !h || CUSTOM_AGENT_HANDLE_RE.test(h), { message: t('handleInvalid') }),
    description: z.string().trim().max(2000),
    instructions: z.string().trim().max(20_000),
    outputTemplate: z.string().max(20_000),
    note: z.string().trim().max(300),
    knowledge: CustomAgentKnowledgeSchema,
    nudges: CustomAgentNudgesSchema,
    parallel: CustomAgentParallelSchema,
  }), [t]);
  const form = useZodForm(schema, {
    defaultValues: {
      name: initial?.name ?? EMPTY.name, handle: initialHandle ?? '', description: initial?.description ?? '',
      instructions: initial?.instructions ?? '', outputTemplate: initial?.outputTemplate ?? EMPTY.outputTemplate, note: '',
      knowledge: initial?.knowledge ?? EMPTY.knowledge, nudges: initial?.nudges ?? EMPTY.nudges, parallel: initial?.parallel ?? EMPTY.parallel,
    },
  });
  const [name, handle, knowledge, nudges, parallel] = form.watch(['name', 'handle', 'knowledge', 'nudges', 'parallel']) as
    [string, string, CustomAgentConfig['knowledge'], CustomAgentConfig['nudges'], CustomAgentConfig['parallel']];
  const setKnowledge = (k: CustomAgentConfig['knowledge']) => form.setValue('knowledge', k, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
  const setNudges = (n: CustomAgentConfig['nudges']) => form.setValue('nudges', n, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
  const derived = handle || (name.trim() ? customAgentHandleFrom(name) : '');

  const fieldKeys = drafts.filter((d) => d.key && d.type !== 'file');

  async function submit(v: z.output<typeof schema>) {
    const { fields, error } = fromDrafts(drafts, t);
    if (error) { form.setError('root', { message: error }); return; }
    const keys = new Set(fields.map((f) => f.key));
    try {
      await onSave({
        name: v.name, description: v.description, instructions: v.instructions, inputs: fields, knowledge: v.knowledge,
        outputTemplate: v.outputTemplate, nudges: { ...v.nudges, requiredInputs: v.nudges.requiredInputs.filter((k) => keys.has(k)) },
        parallel: v.parallel,
        ...(v.handle && v.handle !== initialHandle ? { handle: v.handle } : {}),
        ...(v.note ? { note: v.note } : {}),
      });
      form.setValue('note', '');
    } catch (e) {
      form.setError('root', { message: errorMessage(e) });
    }
  }

  const section = 'space-y-4 p-5';
  const legend = 'font-display text-base';

  return (
    <Form form={form} onSubmit={submit} className="space-y-4">
      <Card className={section}>
        <h2 className={legend}>{t('basics')}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input {...f} disabled={readOnly} maxLength={120} placeholder={t('namePlaceholder')} />}
          </FormField>
          <FormField form={form} name="handle" label={t('handle')} hint={derived ? t.rich('mentionHint', { handle: derived, code: (c) => <code>{c}</code> }) : t('mentionHintEmpty')}>
            {(f) => (
              <Input
                {...f} disabled={readOnly} maxLength={40} placeholder={derived || t('handlePlaceholder')} autoCapitalize="none" spellCheck={false}
                onChange={(e) => { e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); void f.onChange(e); }}
              />
            )}
          </FormField>
          <FormField form={form} name="description" label={t('description')} className="sm:col-span-2" hint={t('descriptionHint')}>
            {(f) => <Textarea {...f} rows={2} disabled={readOnly} maxLength={2000} />}
          </FormField>
          <FormField form={form} name="instructions" label={t('instructions')} className="sm:col-span-2" hint={t('instructionsHint')}>
            {(f) => <Textarea {...f} rows={8} disabled={readOnly} maxLength={20_000} />}
          </FormField>
        </div>
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>{t('inputs')}</h2>
          <p className="text-sm text-fg-muted">{t('inputsHint')}</p>
        </div>
        <FieldsEditor fields={drafts} onChange={setDrafts} disabled={readOnly} />
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>{t('knowledge')}</h2>
          <p className="text-sm text-fg-muted">{t('knowledgeHint')}</p>
        </div>
        <KnowledgePicker value={knowledge} onChange={setKnowledge} disabled={readOnly} />
        <SectionError error={form.formState.errors.knowledge} />
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>{t('outputTemplate')}</h2>
          <p className="text-sm text-fg-muted">{t('outputTemplateHint')}</p>
        </div>
        <Textarea aria-label={t('outputTemplate')} rows={8} className="font-mono text-ui" disabled={readOnly} maxLength={20_000} {...form.register('outputTemplate')} />
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>{t('nudges')}</h2>
          <p className="text-sm text-fg-muted">{t('nudgesHint')}</p>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('alwaysAsk')}</legend>
          {fieldKeys.length === 0 && <p className="text-xs text-fg-subtle">{t('saveInputsFirst')}</p>}
          {fieldKeys.map((d) => (
            <label key={d.key} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={nudges.requiredInputs.includes(d.key) || d.required}
                disabled={readOnly || d.required}
                onCheckedChange={(v) => setNudges({ ...nudges, requiredInputs: v === true ? [...nudges.requiredInputs, d.key] : nudges.requiredInputs.filter((k) => k !== d.key) })}
              />
              {d.label || d.key}{d.required && <span className="text-xs text-fg-subtle">{t('requiredField')}</span>}
            </label>
          ))}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('confirmBefore')}</legend>
          {CUSTOM_AGENT_CONFIRM_ACTIONS.map((a: CustomAgentConfirmAction) => (
            <label key={a} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={nudges.confirmBefore.includes(a)} disabled={readOnly}
                onCheckedChange={(v) => setNudges({ ...nudges, confirmBefore: v === true ? [...nudges.confirmBefore, a] : nudges.confirmBefore.filter((x) => x !== a) })}
              />
              {t('confirm.' + a)}
            </label>
          ))}
        </fieldset>
        <SectionError error={form.formState.errors.nudges} />
      </Card>

      <Card className={section}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className={legend}>{t('parallel')}</h2>
            <p className="text-sm text-fg-muted">{t('parallelHint')}</p>
          </div>
          <Switch
            aria-label={t('parallel')} checked={parallel.enabled} disabled={readOnly}
            onCheckedChange={(v) => form.setValue('parallel.enabled', v, { shouldDirty: true })}
          />
        </div>
        {parallel.enabled && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              form={form} name="parallel.maxWorkers" label={t('documentsAtATime')}
              render={({ value, setValue, id, invalid }) => (
                <Select className="w-full" id={id} aria-invalid={invalid || undefined} value={String(value)} disabled={readOnly} onChange={(e) => setValue(Number(e.target.value))}>
                  {Array.from({ length: CUSTOM_AGENT_MAX_WORKERS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              )}
            />
            <FormField form={form} name="parallel.splitBy" label={t('splitBy')}>
              {(f) => (
                <Select className="w-full" disabled={readOnly} {...f}>
                  <option value="document">{t('document')}</option>
                  <option value="none">{t('dontSplit')}</option>
                </Select>
              )}
            </FormField>
          </div>
        )}
      </Card>

      {!readOnly && (
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-border bg-bg/95 px-1 py-3 backdrop-blur sm:flex-row sm:items-center">
          {!isNew && (
            <Input aria-label={t('whatChangedAria')} maxLength={300} placeholder={t('whatChanged')} className="sm:flex-1" {...form.register('note')} />
          )}
          <FormRootError form={form} className="sm:mr-auto" />
          <SubmitButton form={form} loading={saving} className="sm:ml-auto">{isNew ? t('createAgent') : t('saveNewVersion')}</SubmitButton>
        </div>
      )}
    </Form>
  );
}

/** The first validation message inside a structured section (knowledge, nudges), translated. */
function SectionError({ error }: { error: unknown }) {
  const tv = useTranslations('validation') as unknown as (key: string) => string;
  const find = (e: unknown): string | undefined => {
    if (!e || typeof e !== 'object') return undefined;
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string' && m) return m;
    for (const v of Object.values(e)) { const r = find(v); if (r) return r; }
    return undefined;
  };
  const message = translateMessage(find(error), tv);
  return message ? <p role="alert" className="text-xs text-negative">{message}</p> : null;
}

function KnowledgePicker({ value, onChange, disabled }: { value: CustomAgentConfig['knowledge']; onChange: (k: CustomAgentConfig['knowledge']) => void; disabled?: boolean }) {
  const t = useTranslations('agentBuilder.editor');
  const projects = useProjects();
  const sources = useSources();
  const books = usePlaybooks();
  const [open, setOpen] = useState<string | null>(null);
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const toggle = <K extends 'projectIds' | 'fileIds' | 'playbookIds'>(k: K, id: string) =>
    onChange({ ...value, [k]: value[k].includes(id) ? value[k].filter((x) => x !== id) : [...value[k], id] });
  const toggleSource = (id: KnowledgeSourceId) =>
    onChange({ ...value, sources: value.sources.includes(id) ? value.sources.filter((s) => s !== id) : [...value.sources, id] });
  const row = 'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2';
  const heading = 'mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-fg-subtle';
  const knownProjects = new Set((projects.data ?? []).map((p) => p.id));
  const hidden = value.projectIds.filter((id) => !knownProjects.has(id)).length;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div>
        <p className={heading}><FolderLock className="h-3.5 w-3.5" />{t('vaultProjectsFiles')}</p>
        {projects.isLoading && <p className="px-2 text-xs text-fg-subtle">{t('loading')}</p>}
        {projects.data?.length === 0 && <p className="px-2 text-xs text-fg-subtle">{t('noProjects')}</p>}
        <div className="max-h-72 overflow-y-auto">
          {projects.data?.map((p) => (
            <div key={p.id}>
              <div className={row}>
                <Checkbox checked={value.projectIds.includes(p.id)} disabled={disabled || (!value.projectIds.includes(p.id) && value.projectIds.length >= 10)} onCheckedChange={() => toggle('projectIds', p.id)} aria-label={t('useAllOf', { name: p.name })} />
                <button type="button" className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
                  <span className="truncate">{p.name}</span>
                  <span className="flex items-center text-2xs text-fg-subtle">{t('files')} <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open === p.id && 'rotate-90')} /></span>
                </button>
              </div>
              {open === p.id && (
                <ProjectFilePicker projectId={p.id} selected={value.fileIds} disabled={disabled} onToggle={(f) => { setFileNames((m) => ({ ...m, [f.id]: f.name })); toggle('fileIds', f.id); }} />
              )}
            </div>
          ))}
        </div>
        {hidden > 0 && <p className="mt-1 px-2 text-xs text-fg-subtle">{t('hiddenProjects', { count: hidden })}</p>}
        {value.fileIds.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5 px-2">
            {value.fileIds.map((id) => (
              <span key={id} className="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-surface-2 py-0.5 pl-1.5 pr-0.5 text-xs text-fg-muted">
                <FileText className="h-3 w-3 shrink-0" /><span className="truncate">{fileNames[id] ?? t('document')}</span>
                {!disabled && <button type="button" aria-label={t('removeFile')} onClick={() => toggle('fileIds', id)} className="rounded p-0.5 hover:bg-surface-3"><X className="h-3 w-3" /></button>}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-4">
        <div>
          <p className={heading}><Globe className="h-3.5 w-3.5" />{t('publicSources')}</p>
          {sources.data?.map((s) => {
            const unavailable = !s.enabled || !s.configured;
            return (
              <label key={s.id} className={cn(row, unavailable && 'opacity-55')}>
                <Checkbox checked={value.sources.includes(s.id)} disabled={disabled || (unavailable && !value.sources.includes(s.id))} onCheckedChange={() => toggleSource(s.id)} />
                <span>{s.name}{unavailable && <span className="ml-1 text-xs text-fg-subtle">({!s.enabled ? t('disabled') : t('notConfigured')})</span>}</span>
              </label>
            );
          })}
        </div>
        <div>
          <p className={heading}><ScrollText className="h-3.5 w-3.5" />{t('playbooks')}</p>
          {books.data?.length === 0 && <p className="px-2 text-xs text-fg-subtle">{t('noPlaybooks')}</p>}
          {books.isError && <p className="px-2 text-xs text-fg-subtle">{t('playbooksUnavailable')}</p>}
          {books.data?.map((b) => (
            <label key={b.id} className={row}>
              <Checkbox checked={value.playbookIds.includes(b.id)} disabled={disabled || (!value.playbookIds.includes(b.id) && value.playbookIds.length >= 5)} onCheckedChange={() => toggle('playbookIds', b.id)} />
              <span className="min-w-0 truncate">{b.name}<span className="ml-1 text-xs text-fg-subtle">{b.contractType}</span></span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

function ProjectFilePicker({ projectId, selected, disabled, onToggle }: { projectId: string; selected: string[]; disabled?: boolean; onToggle: (f: FileDTO) => void }) {
  const t = useTranslations('agentBuilder.editor');
  const files = useQuery({ queryKey: ['project-files', projectId], queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files?limit=1000`) });
  const shown = useMemo(() => (files.data ?? []).slice(0, 100), [files.data]);
  return (
    <div className="mb-1 ml-7 mr-2 max-h-44 overflow-y-auto rounded-md border border-border bg-surface-2/50 p-1.5">
      {files.isLoading && <p className="px-1 text-xs text-fg-subtle">{t('loading')}</p>}
      {files.data?.length === 0 && <p className="px-1 text-xs text-fg-subtle">{t('noFiles')}</p>}
      {shown.map((f) => (
        <label key={f.id} className="flex items-center gap-2 rounded px-1 py-1 text-xs hover:bg-surface-2">
          <Checkbox checked={selected.includes(f.id)} disabled={disabled} onCheckedChange={() => onToggle(f)} />
          <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
        </label>
      ))}
    </div>
  );
}
