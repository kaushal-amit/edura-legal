'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FileText, FolderLock, Globe, ScrollText, X } from 'lucide-react';
import {
  CUSTOM_AGENT_CONFIRM_ACTIONS, CUSTOM_AGENT_CONFIRM_LABELS, CUSTOM_AGENT_HANDLE_RE, CUSTOM_AGENT_MAX_WORKERS, customAgentHandleFrom,
  type CustomAgentConfig, type CustomAgentConfirmAction, type FileDTO, type KnowledgeSourceId,
} from '@edura/shared';
import { Button, Card, Checkbox, Field, Input, Select, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjects, useSources } from '@/lib/hooks';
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
  const [cfg, setCfg] = useState<CustomAgentConfig>(initial ?? EMPTY);
  const [drafts, setDrafts] = useState<FieldDraft[]>((initial?.inputs ?? []).map(toDraft));
  const [handle, setHandle] = useState(initialHandle ?? '');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<CustomAgentConfig>) => setCfg((c) => ({ ...c, ...patch }));
  const derived = handle || (cfg.name.trim() ? customAgentHandleFrom(cfg.name) : '');

  const fieldKeys = drafts.filter((d) => d.key && d.type !== 'file');

  async function submit() {
    setErr(null);
    if (!cfg.name.trim()) { setErr('Give the agent a name'); return; }
    if (handle && !CUSTOM_AGENT_HANDLE_RE.test(handle)) { setErr('Handles use 2-40 lowercase letters, digits and hyphens'); return; }
    const { fields, error } = fromDrafts(drafts);
    if (error) { setErr(error); return; }
    const keys = new Set(fields.map((f) => f.key));
    await onSave({
      ...cfg, name: cfg.name.trim(), inputs: fields,
      nudges: { ...cfg.nudges, requiredInputs: cfg.nudges.requiredInputs.filter((k) => keys.has(k)) },
      ...(handle && handle !== initialHandle ? { handle } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    setNote('');
  }

  const section = 'space-y-4 p-5';
  const legend = 'font-display text-base';

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Card className={section}>
        <h2 className={legend}>Basics</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="ab-name">
            <Input id="ab-name" value={cfg.name} disabled={readOnly} maxLength={120} onChange={(e) => set({ name: e.target.value })} placeholder="Supplier contract review" />
          </Field>
          <Field label="Handle" htmlFor="ab-handle" hint={derived ? <>Mention it in Assist as <code>@{derived}</code></> : 'Used to @-mention the agent in Assist'}>
            <Input id="ab-handle" value={handle} disabled={readOnly} maxLength={40} placeholder={derived || 'supplier-review'} onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} />
          </Field>
          <Field label="Description" htmlFor="ab-desc" className="sm:col-span-2" hint="What it is for. Used to suggest the agent when an Assist prompt matches.">
            <Textarea id="ab-desc" rows={2} value={cfg.description} disabled={readOnly} maxLength={2000} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <Field label="Instructions" htmlFor="ab-instr" className="sm:col-span-2" hint="The goal, what to check, and how to judge it. Refer to inputs as {{key}}.">
            <Textarea id="ab-instr" rows={8} value={cfg.instructions} disabled={readOnly} maxLength={20_000} onChange={(e) => set({ instructions: e.target.value })} />
          </Field>
        </div>
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>Inputs</h2>
          <p className="text-sm text-fg-muted">What the runner fills in. Required inputs that are missing are asked for when the run starts.</p>
        </div>
        <FieldsEditor fields={drafts} onChange={setDrafts} disabled={readOnly} />
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>Knowledge</h2>
          <p className="text-sm text-fg-muted">Context every run gets. Each runner only receives the projects and files they can open themselves.</p>
        </div>
        <KnowledgePicker value={cfg.knowledge} onChange={(knowledge) => set({ knowledge })} disabled={readOnly} />
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>Output template</h2>
          <p className="text-sm text-fg-muted">A Markdown outline of the deliverable. Headings become its sections, in this order.</p>
        </div>
        <Textarea aria-label="Output template" rows={8} className="font-mono text-[13px]" value={cfg.outputTemplate} disabled={readOnly} maxLength={20_000} onChange={(e) => set({ outputTemplate: e.target.value })} />
      </Card>

      <Card className={section}>
        <div>
          <h2 className={legend}>Nudges</h2>
          <p className="text-sm text-fg-muted">The agent pauses and asks, using the same question card as other agent runs.</p>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Always ask for these inputs if missing</legend>
          {fieldKeys.length === 0 && <p className="text-xs text-fg-subtle">Save inputs first; then choose which ones are critical.</p>}
          {fieldKeys.map((d) => (
            <label key={d.key} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={cfg.nudges.requiredInputs.includes(d.key) || d.required}
                disabled={readOnly || d.required}
                onCheckedChange={(v) => set({ nudges: { ...cfg.nudges, requiredInputs: v === true ? [...cfg.nudges.requiredInputs, d.key] : cfg.nudges.requiredInputs.filter((k) => k !== d.key) } })}
              />
              {d.label || d.key}{d.required && <span className="text-xs text-fg-subtle">(required field)</span>}
            </label>
          ))}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Confirm before</legend>
          {CUSTOM_AGENT_CONFIRM_ACTIONS.map((a: CustomAgentConfirmAction) => (
            <label key={a} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={cfg.nudges.confirmBefore.includes(a)} disabled={readOnly}
                onCheckedChange={(v) => set({ nudges: { ...cfg.nudges, confirmBefore: v === true ? [...cfg.nudges.confirmBefore, a] : cfg.nudges.confirmBefore.filter((x) => x !== a) } })}
              />
              {CUSTOM_AGENT_CONFIRM_LABELS[a]}
            </label>
          ))}
        </fieldset>
      </Card>

      <Card className={section}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className={legend}>Parallel mode</h2>
            <p className="text-sm text-fg-muted">Review each document in scope separately and at the same time, then merge the results into the output template.</p>
          </div>
          <Switch aria-label="Parallel mode" checked={cfg.parallel.enabled} disabled={readOnly} onCheckedChange={(v) => set({ parallel: { ...cfg.parallel, enabled: v } })} />
        </div>
        {cfg.parallel.enabled && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Documents at a time" htmlFor="ab-workers">
              <Select id="ab-workers" value={String(cfg.parallel.maxWorkers)} disabled={readOnly} onChange={(e) => set({ parallel: { ...cfg.parallel, maxWorkers: Number(e.target.value) } })}>
                {Array.from({ length: CUSTOM_AGENT_MAX_WORKERS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </Field>
            <Field label="Split the work by" htmlFor="ab-split">
              <Select id="ab-split" value={cfg.parallel.splitBy} disabled={readOnly} onChange={(e) => set({ parallel: { ...cfg.parallel, splitBy: e.target.value as 'document' | 'none' } })}>
                <option value="document">Document</option>
                <option value="none">Don&apos;t split (single analysis)</option>
              </Select>
            </Field>
          </div>
        )}
      </Card>

      {!readOnly && (
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-border bg-bg/95 px-1 py-3 backdrop-blur sm:flex-row sm:items-center">
          {!isNew && (
            <Input aria-label="What changed (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="What changed? (optional, shown in the version history)" className="sm:flex-1" />
          )}
          {err && <p role="alert" className="text-sm text-negative sm:mr-auto">{err}</p>}
          <Button type="submit" loading={saving} className="sm:ml-auto">{isNew ? 'Create agent' : 'Save new version'}</Button>
        </div>
      )}
    </form>
  );
}

function KnowledgePicker({ value, onChange, disabled }: { value: CustomAgentConfig['knowledge']; onChange: (k: CustomAgentConfig['knowledge']) => void; disabled?: boolean }) {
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
        <p className={heading}><FolderLock className="h-3.5 w-3.5" />Vault projects and files</p>
        {projects.isLoading && <p className="px-2 text-xs text-fg-subtle">Loading…</p>}
        {projects.data?.length === 0 && <p className="px-2 text-xs text-fg-subtle">No projects you can open.</p>}
        <div className="max-h-72 overflow-y-auto">
          {projects.data?.map((p) => (
            <div key={p.id}>
              <div className={row}>
                <Checkbox checked={value.projectIds.includes(p.id)} disabled={disabled || (!value.projectIds.includes(p.id) && value.projectIds.length >= 10)} onCheckedChange={() => toggle('projectIds', p.id)} aria-label={`Use all of ${p.name}`} />
                <button type="button" className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
                  <span className="truncate">{p.name}</span>
                  <span className="flex items-center text-[11px] text-fg-subtle">Files <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open === p.id && 'rotate-90')} /></span>
                </button>
              </div>
              {open === p.id && (
                <ProjectFilePicker projectId={p.id} selected={value.fileIds} disabled={disabled} onToggle={(f) => { setFileNames((m) => ({ ...m, [f.id]: f.name })); toggle('fileIds', f.id); }} />
              )}
            </div>
          ))}
        </div>
        {hidden > 0 && <p className="mt-1 px-2 text-xs text-fg-subtle">{hidden} project{hidden === 1 ? '' : 's'} you cannot open {hidden === 1 ? 'is' : 'are'} kept.</p>}
        {value.fileIds.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5 px-2">
            {value.fileIds.map((id) => (
              <span key={id} className="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-surface-2 py-0.5 pl-1.5 pr-0.5 text-xs text-fg-muted">
                <FileText className="h-3 w-3 shrink-0" /><span className="truncate">{fileNames[id] ?? 'Document'}</span>
                {!disabled && <button type="button" aria-label="Remove file" onClick={() => toggle('fileIds', id)} className="rounded p-0.5 hover:bg-surface-3"><X className="h-3 w-3" /></button>}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="space-y-4">
        <div>
          <p className={heading}><Globe className="h-3.5 w-3.5" />Public sources</p>
          {sources.data?.map((s) => {
            const unavailable = !s.enabled || !s.configured;
            return (
              <label key={s.id} className={cn(row, unavailable && 'opacity-55')}>
                <Checkbox checked={value.sources.includes(s.id)} disabled={disabled || (unavailable && !value.sources.includes(s.id))} onCheckedChange={() => toggleSource(s.id)} />
                <span>{s.name}{unavailable && <span className="ml-1 text-xs text-fg-subtle">({!s.enabled ? 'disabled' : 'not configured'})</span>}</span>
              </label>
            );
          })}
        </div>
        <div>
          <p className={heading}><ScrollText className="h-3.5 w-3.5" />Playbooks</p>
          {books.data?.length === 0 && <p className="px-2 text-xs text-fg-subtle">No playbooks yet.</p>}
          {books.isError && <p className="px-2 text-xs text-fg-subtle">Playbooks are not available to you.</p>}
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
  const files = useQuery({ queryKey: ['project-files', projectId], queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files`) });
  const shown = useMemo(() => (files.data ?? []).slice(0, 100), [files.data]);
  return (
    <div className="mb-1 ml-7 mr-2 max-h-44 overflow-y-auto rounded-md border border-border bg-surface-2/50 p-1.5">
      {files.isLoading && <p className="px-1 text-xs text-fg-subtle">Loading…</p>}
      {files.data?.length === 0 && <p className="px-1 text-xs text-fg-subtle">No files.</p>}
      {shown.map((f) => (
        <label key={f.id} className="flex items-center gap-2 rounded px-1 py-1 text-xs hover:bg-surface-2">
          <Checkbox checked={selected.includes(f.id)} disabled={disabled} onCheckedChange={() => onToggle(f)} />
          <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
        </label>
      ))}
    </div>
  );
}
