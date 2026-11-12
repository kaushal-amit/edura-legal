'use client';
// Phase 8 — G (G15): the unified Library view (All / examples / workflows / agents / playbooks / templates) with
// practice-area tags, tag editing for resources the user can edit, and the template upload shared with exports.
import { useRef, useState } from 'react';
import { z } from 'zod';
import Link from 'next/link';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, BookMarked, FileText, FileUp, Lightbulb, ListChecks, MessageSquareText, Tags, Workflow } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { PRACTICE_AREAS, type LibraryAllDTO, type LibraryEntryDTO, type LibraryKind, type LibraryTemplateDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, Skeleton, Switch, Tabs, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

export type LibraryTab = 'all' | LibraryKind;
export const LIBRARY_TABS: LibraryTab[] = ['all', 'prompt', 'example', 'workflow', 'agent', 'playbook', 'template'];
const ICON: Record<LibraryKind, typeof Bot> = { prompt: MessageSquareText, example: Lightbulb, workflow: Workflow, agent: Bot, playbook: ListChecks, template: FileText };

export const parseAreas = (raw: string): string[] => [...new Set(raw.split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 10);

export function useLibraryAll(kind: LibraryTab, q: string, practiceArea: string) {
  return useQuery({
    queryKey: ['library-all', { kind, q, practiceArea }],
    queryFn: () => {
      const p = new URLSearchParams({ kind });
      if (q) p.set('q', q);
      if (practiceArea) p.set('practiceArea', practiceArea);
      return api.get<LibraryAllDTO>(`/library/all?${p.toString()}`);
    },
    placeholderData: keepPreviousData,
  });
}

/** Tabs with counts (from the All query) and a practice-area filter. */
export function LibraryTabs({ value, onChange, counts }: { value: LibraryTab; onChange: (t: LibraryTab) => void; counts?: Record<LibraryKind, number> }) {
  const t = useTranslations('libraryP8');
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null;
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as LibraryTab)}>
      <TabsList aria-label={t('tabsLabel')} className="overflow-x-auto">
        {LIBRARY_TABS.map((k) => (
          <TabsTrigger key={k} value={k}>
            {t(`kinds.${k}`)}{counts && <span className="text-2xs tabular-nums text-fg-subtle">{k === 'all' ? total : counts[k]}</span>}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function PracticeAreaFilter({ value, onChange, areas }: { value: string; onChange: (v: string) => void; areas: string[] }) {
  const t = useTranslations('libraryP8');
  if (!areas.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('practiceArea')}>
      <Tags className="mr-0.5 h-3.5 w-3.5 text-fg-subtle" aria-hidden />
      {['', ...areas].map((a) => (
        <button key={a || '__any'} type="button" aria-pressed={value === a} onClick={() => onChange(a)}
          className={cn('rounded-full border px-2.5 py-0.5 text-xs transition-colors',
            value === a ? 'border-fg bg-fg text-bg' : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg')}>
          {a || t('anyArea')}
        </button>
      ))}
    </div>
  );
}

export function LibraryAllView({ data, loading, error, onRetry, onUsePrompt }: {
  data?: LibraryAllDTO; loading: boolean; error: unknown; onRetry: () => void; onUsePrompt: (body: string, id: string) => void;
}) {
  const t = useTranslations('libraryP8');
  const [tagging, setTagging] = useState<LibraryEntryDTO | null>(null);
  if (loading && !data) return <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-[130px] rounded-lg" />)}</div>;
  if (error && !data) return <ErrorState title={t('loadFailed')} description={errorMessage(error)} onRetry={onRetry} />;
  if (!data?.entries.length) return <EmptyState icon={<BookMarked />} title={t('empty')} description={t('emptyHint')} />;
  return (
    <>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {data.entries.map((e) => {
          const Icon = ICON[e.kind];
          const open = e.kind === 'template' ? undefined : e.href;
          return (
            <li key={`${e.kind}:${e.id}`}>
              <Card className="flex h-full flex-col transition-colors hover:border-border-strong">
                <div className="flex flex-1 flex-col gap-1.5 p-4">
                  <span className="flex items-start gap-2">
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
                    {open && e.kind !== 'prompt' && e.kind !== 'example'
                      ? <Link href={open} className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug hover:underline">{e.title}</Link>
                      : <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug">{e.title}</span>}
                    <Badge className="shrink-0">{t(`kinds.${e.kind}`)}</Badge>
                  </span>
                  {e.description && <span className="line-clamp-3 text-ui leading-relaxed text-fg-muted">{e.description}</span>}
                  <span className="mt-1 flex flex-wrap gap-1">
                    {e.practiceAreas.map((a) => <span key={a} className="rounded-md bg-accent-soft px-1.5 py-0.5 text-2xs text-accent">{a}</span>)}
                    {e.tags.slice(0, 3).map((tag) => <span key={tag} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-2xs text-fg-muted">{tag}</span>)}
                  </span>
                </div>
                <div className="flex items-center gap-1 border-t border-border px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-2xs text-fg-subtle">{[e.ownerName, e.shared ? t('shared') : null].filter(Boolean).join(' · ')}</span>
                  {(e.kind === 'prompt' || e.kind === 'example') && e.body && <Button variant="ghost" size="sm" onClick={() => onUsePrompt(e.body!, e.id)}>{t('use')}</Button>}
                  {e.kind === 'template' && <a href={api.url(`/library/templates/${e.id}/download`)} className="rounded-md px-2 py-1 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg">{t('download')}</a>}
                  {e.canEdit && <Button variant="ghost" size="sm" onClick={() => setTagging(e)}><Tags className="h-3.5 w-3.5" />{t('tag')}</Button>}
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      {tagging && <TagDialog entry={tagging} onClose={() => setTagging(null)} />}
    </>
  );
}

function TagDialog({ entry, onClose }: { entry: LibraryEntryDTO; onClose: () => void }) {
  const t = useTranslations('libraryP8');
  const qc = useQueryClient();
  const [text, setText] = useState(entry.practiceAreas.join(', '));
  const save = useMutation({
    mutationFn: () => {
      const practiceAreas = parseAreas(text);
      if (entry.kind === 'prompt' || entry.kind === 'example') return api.patch(`/library/${entry.id}`, { practiceAreas });
      if (entry.kind === 'template') return api.patch(`/library/templates/${entry.id}`, { practiceAreas });
      return api.put(`/library/tags/${entry.kind}/${entry.id}`, { practiceAreas });
    },
    onSuccess: () => { toast.success(t('tagSaved')); void qc.invalidateQueries({ queryKey: ['library-all'] }); void qc.invalidateQueries({ queryKey: ['library'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t('tagTitle', { title: entry.title })} description={t('tagHint')} className="w-[min(520px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Input value={text} onChange={(e) => setText(e.target.value)} list="practice-areas" aria-label={t('practiceArea')} placeholder={PRACTICE_AREAS.slice(0, 3).join(', ')} />
          <datalist id="practice-areas">{PRACTICE_AREAS.map((a) => <option key={a} value={a} />)}</datalist>
          <div className="flex flex-wrap gap-1">
            {PRACTICE_AREAS.map((a) => (
              <button key={a} type="button" className="rounded-full border border-border px-2 py-0.5 text-2xs text-fg-muted hover:text-fg"
                onClick={() => setText((cur) => parseAreas(`${cur},${a}`).join(', '))}>{a}</button>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" loading={save.isPending}>{t('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Mirrors LibraryTemplateFieldsSchema; the file is required.
const templateSchema = z.object({
  file: z.custom<File>((v) => typeof File !== 'undefined' && v instanceof File, { message: 'validation.required' }),
  name: z.string().trim().max(200),
  description: z.string().trim().max(2000),
  areas: z.string().max(1000),
  published: z.boolean(),
});

export function UploadTemplateDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('libraryP8.templates');
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const form = useZodForm(templateSchema, { defaultValues: { name: '', description: '', areas: '', published: false } });
  const file = form.watch('file') as File | undefined;
  const upload = useMutation({
    mutationFn: async (v: z.output<typeof templateSchema>) => {
      const fd = new FormData();
      fd.append('file', v.file);
      fd.append('name', v.name || v.file.name.replace(/\.[^.]+$/, ''));
      fd.append('description', v.description);
      fd.append('practiceAreas', JSON.stringify(parseAreas(v.areas)));
      fd.append('published', String(v.published));
      const res = await fetch(api.url('/library/templates'), { method: 'POST', credentials: 'include', body: fd });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : res.statusText;
        throw new ApiError(res.status, message || t('uploadFailed'), data);
      }
      return data as LibraryTemplateDTO;
    },
    onSuccess: () => { toast.success(t('uploaded')); void qc.invalidateQueries({ queryKey: ['library-all'] }); onClose(); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(560px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => upload.mutate(v)} className="flex flex-col gap-3">
          <FormField form={form} name="file" label={t('choose')} className="[&>label]:sr-only" render={({ id, invalid, setValue }) => (
            <>
              <input ref={input} type="file" accept=".docx,.dotx,.xlsx,.xltx,.pptx,.potx" className="hidden" onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setValue(f);
                if (!form.getValues('name')) form.setValue('name', f.name.replace(/\.[^.]+$/, ''));
              }} />
              <button id={id} type="button" aria-invalid={invalid || undefined} onClick={() => input.current?.click()}
                className={cn('flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-6 text-center transition-colors hover:bg-surface-2', invalid ? 'border-negative' : 'border-border-strong')}>
                <FileUp className="h-5 w-5 text-fg-subtle" />
                <span className="text-ui font-medium">{file ? file.name : t('choose')}</span>
                <span className="text-xs text-fg-subtle">{t('formats')}</span>
              </button>
            </>
          )} />
          <FormField form={form} name="name" label={t('name')}>{(f) => <Input {...f} maxLength={200} />}</FormField>
          <FormField form={form} name="description" label={t('descriptionLabel')}>{(f) => <Textarea {...f} rows={2} maxLength={2000} />}</FormField>
          <FormField form={form} name="areas" label={t('practiceAreas')} hint={t('practiceAreasHint')}>{(f) => <Input {...f} list="practice-areas-tpl" />}</FormField>
          <datalist id="practice-areas-tpl">{PRACTICE_AREAS.map((a) => <option key={a} value={a} />)}</datalist>
          <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2.5">
            <span className="text-ui font-medium">{t('publish')}</span>
            <Switch checked={form.watch('published')} onCheckedChange={(v) => form.setValue('published', v, { shouldDirty: true })} aria-label={t('publish')} />
          </label>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <SubmitButton form={form} loading={upload.isPending}>{t('upload')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
