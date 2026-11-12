'use client';
import { useState } from 'react';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, GitMerge, MapPin, Pencil, Plus, Trash2, User } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  CHRONOLOGY_ENTITY_KINDS,
  type ChronologyEntityDTO, type ChronologyEntityKind, type ChronologyIssueDTO,
} from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Input, OverflowActions, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errText, stripMock } from './shared';
import { confirmAsync } from '@/components/common/confirm';

const KIND_ICON: Record<ChronologyEntityKind, React.ReactNode> = {
  person: <User className="h-4 w-4" />, organization: <Building2 className="h-4 w-4" />, place: <MapPin className="h-4 w-4" />,
  document: <Pencil className="h-4 w-4" />, other: <User className="h-4 w-4" />,
};
const KIND_KEYS: Record<ChronologyEntityKind, string> = { person: 'person', organization: 'organization', place: 'place', document: 'document', other: 'other' };

// Mirrors CreateChronologyEntitySchema (aliases are typed comma-separated).
const entitySchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(CHRONOLOGY_ENTITY_KINDS),
  description: z.string().max(2000),
  aliases: z.string().superRefine((s, ctx) => {
    const list = s.split(',').map((a) => a.trim()).filter(Boolean);
    if (list.length > 50) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'array', maximum: 50, inclusive: true });
    else if (list.some((a) => a.length > 200)) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 200, inclusive: true });
  }),
});

function EntityDialog({ chronologyId, entity, open, onOpenChange }: { chronologyId: string; entity: ChronologyEntityDTO | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useTranslations('chronologies.entities');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  // Mounted per entity (keyed), so the defaults are fresh each time the dialog opens.
  const form = useZodForm(entitySchema, {
    defaultValues: { name: entity?.name ?? '', kind: entity?.kind ?? 'person', description: entity?.description ?? '', aliases: (entity?.aliases ?? []).join(', ') },
  });
  const save = useMutation({
    mutationFn: (v: z.output<typeof entitySchema>) => {
      const body = { name: v.name, kind: v.kind, description: v.description, aliases: v.aliases.split(',').map((a) => a.trim()).filter(Boolean) };
      return entity ? api.patch(`/chronologies/${chronologyId}/entities/${entity.id}`, body) : api.post(`/chronologies/${chronologyId}/entities`, body);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['chronology-entities', chronologyId] }); void qc.invalidateQueries({ queryKey: ['chronology', chronologyId] }); onOpenChange(false); },
    onError: (e) => form.setError('root', { message: errText(e, t('saveError')) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={entity ? t('editEntity') : t('addEntity')}>
        <Form form={form} className="space-y-3" onSubmit={(v) => save.mutate(v)}>
          <FormField form={form} name="name" label={t('name')} required>{(f) => <Input maxLength={200} {...f} />}</FormField>
          <FormField form={form} name="kind" label={t('kind')}>
            {(f) => (
              <Select {...f}>
                {CHRONOLOGY_ENTITY_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${KIND_KEYS[k]}`)}</option>)}
              </Select>
            )}
          </FormField>
          <FormField form={form} name="description" label={t('role')}>{(f) => <Textarea rows={2} maxLength={2000} {...f} />}</FormField>
          <FormField form={form} name="aliases" label={t('aliases')} hint={t('aliasesHint')}>{(f) => <Input {...f} />}</FormField>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button><SubmitButton form={form} loading={save.isPending}>{tc('save')}</SubmitButton></div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

const mergeSchema = z.object({ intoId: z.string().min(1, { message: 'validation.choose' }) });

function MergeDialog({ chronologyId, from, entities, onOpenChange }: { chronologyId: string; from: ChronologyEntityDTO | null; entities: ChronologyEntityDTO[]; onOpenChange: (v: boolean) => void }) {
  const t = useTranslations('chronologies.entities');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(mergeSchema, { defaultValues: { intoId: '' } });
  const merge = useMutation({
    mutationFn: ({ intoId }: z.output<typeof mergeSchema>) => api.post(`/chronologies/${chronologyId}/entities/merge`, { fromId: from!.id, intoId }),
    onSuccess: () => {
      toast.success(t('merged'));
      for (const k of ['chronology-entities', 'chronology-facts', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronologyId] });
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errText(e, t('mergeError')) }),
  });
  return (
    <Dialog open={!!from} onOpenChange={onOpenChange}>
      <DialogContent title={t('mergeTitle', { name: from?.name ?? '' })} description={t('mergeDescription')}>
        <Form form={form} className="space-y-3" onSubmit={(v) => merge.mutate(v)}>
          <FormField form={form} name="intoId" label={t('mergeInto')} required>
            {(f) => (
              <Select {...f}>
                <option value="">{t('choose')}</option>
                {entities.filter((e) => e.id !== from?.id).map((e) => <option key={e.id} value={e.id}>{e.name} ({t(`kinds.${KIND_KEYS[e.kind]}`)}, {e.factCount})</option>)}
              </Select>
            )}
          </FormField>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button><SubmitButton form={form} loading={merge.isPending}><GitMerge className="h-4 w-4" />{t('merge')}</SubmitButton></div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function EntitiesTab({ chronologyId, entities, canEdit, onFilter }: {
  chronologyId: string; entities: ChronologyEntityDTO[]; canEdit: boolean; onFilter(entityId: string): void;
}) {
  const t = useTranslations('chronologies.entities');
  const qc = useQueryClient();
  const [edit, setEdit] = useState<ChronologyEntityDTO | null | 'new'>(null);
  const [merging, setMerging] = useState<ChronologyEntityDTO | null>(null);
  const [kind, setKind] = useState<'' | ChronologyEntityKind>('');
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/chronologies/${chronologyId}/entities/${id}`),
    onSuccess: () => { for (const k of ['chronology-entities', 'chronology-facts', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronologyId] }); },
    onError: (e) => toast.error(errText(e, t('deleteError'))),
  });
  const shown = entities.filter((e) => !kind || e.kind === kind);
  return (
    <div className="px-4 py-5 sm:px-6 lg:px-8">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select aria-label={t('filterByKind')} value={kind} onChange={(e) => setKind(e.target.value as ChronologyEntityKind | '')} className="w-44">
          <option value="">{t('allKinds')}</option>
          {CHRONOLOGY_ENTITY_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${KIND_KEYS[k]}`)}</option>)}
        </Select>
        <span className="text-xs text-fg-muted">{t('shownOf', { shown: shown.length, total: entities.length })}</span>
        {canEdit && <Button variant="secondary" className="ml-auto" onClick={() => setEdit('new')}><Plus className="h-4 w-4" />{t('add')}</Button>}
      </div>
      {!shown.length ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((e) => (
            <li key={e.id}>
              <Card className="flex h-full flex-col gap-2 p-4">
                <div className="flex items-start gap-2">
                  <span className="mt-0.5 text-fg-subtle" aria-hidden title="">{KIND_ICON[e.kind]}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{e.name}</div>
                    <div className="text-xs text-fg-muted">{t(`kinds.${KIND_KEYS[e.kind]}`)}{e.description ? ` · ${stripMock(e.description).text}` : ''}</div>
                  </div>
                  <span className="text-xs tabular-nums text-fg-subtle">{e.factCount}</span>
                </div>
                {e.aliases.length > 0 && <div className="text-xs text-fg-subtle">{t('also', { aliases: e.aliases.join(', ') })}</div>}
                <div className="mt-auto flex items-center justify-between gap-1 pt-1">
                  <Button size="sm" variant="ghost" className="-ml-2" onClick={() => onFilter(e.id)}>{t('showFacts')}</Button>
                  {canEdit && (
                    <OverflowActions
                      size="icon-sm"
                      actions={[
                        { id: 'edit', label: t('edit'), icon: <Pencil className="h-4 w-4" />, onSelect: () => setEdit(e) },
                        { id: 'merge', label: t('merge'), icon: <GitMerge className="h-4 w-4" />, disabled: entities.length < 2, onSelect: () => setMerging(e) },
                        { id: 'del', label: t('deleteNamed', { name: e.name }), icon: <Trash2 className="h-4 w-4" />, danger: true, separatorBefore: true, onSelect: () => { void confirmAsync(t('confirmDeleteEntity', { name: e.name })).then((ok) => { if (ok) remove.mutate(e.id); }); } },
                      ]}
                    />
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {edit && <EntityDialog key={edit === 'new' ? 'new' : edit.id} chronologyId={chronologyId} entity={edit === 'new' ? null : edit} open onOpenChange={(v) => { if (!v) setEdit(null); }} />}
      <MergeDialog key={merging?.id ?? 'none'} chronologyId={chronologyId} from={merging} entities={entities} onOpenChange={(v) => { if (!v) setMerging(null); }} />
    </div>
  );
}

// Mirrors CreateChronologyIssueSchema.
const issueSchema = z.object({ name: z.string().trim().min(1).max(200), description: z.string().max(4000) });

export function IssuesTab({ chronologyId, issues, canEdit, onFilter }: {
  chronologyId: string; issues: ChronologyIssueDTO[]; canEdit: boolean; onFilter(issueId: string): void;
}) {
  const t = useTranslations('chronologies.entities');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [editing, setEditing] = useState<ChronologyIssueDTO | 'new' | null>(null);
  const form = useZodForm(issueSchema, { defaultValues: { name: '', description: '' } });
  const invalidate = () => { for (const k of ['chronology-issues', 'chronology-facts', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronologyId] }); };
  const save = useMutation({
    mutationFn: (v: z.output<typeof issueSchema>) => editing === 'new'
      ? api.post(`/chronologies/${chronologyId}/issues`, v)
      : api.patch(`/chronologies/${chronologyId}/issues/${(editing as ChronologyIssueDTO).id}`, v),
    onSuccess: () => { invalidate(); setEditing(null); },
    onError: (e) => form.setError('root', { message: errText(e, t('issueSaveError')) }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/chronologies/${chronologyId}/issues/${id}`),
    onSuccess: invalidate,
    onError: (e) => toast.error(errText(e, t('issueDeleteError'))),
  });
  const open = (i: ChronologyIssueDTO | 'new') => { setEditing(i); form.reset({ name: i === 'new' ? '' : i.name, description: i === 'new' ? '' : stripMock(i.description).text }); };
  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="text-sm text-fg-muted">{t('issuesIntro')}</p>
        {canEdit && <Button variant="secondary" onClick={() => open('new')}><Plus className="h-4 w-4" />{t('addIssue')}</Button>}
      </div>
      {!issues.length ? <EmptyState title={t('noIssues')} description={t('noIssuesDescription')} /> : (
        <ul className="space-y-2">
          {issues.map((i) => (
            <li key={i.id}>
              <Card className="flex flex-wrap items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><span className="font-medium">{i.name}</span>{i.origin === 'ai' && <Badge variant="outline">{t('suggested')}</Badge>}</div>
                  {i.description && <p className="mt-0.5 text-sm text-fg-muted">{stripMock(i.description).text}</p>}
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => onFilter(i.id)}>{t('factsCount', { count: i.factCount })}</Button>
                  {canEdit && <>
                    <Button size="sm" variant="ghost" aria-label={t('editNamed', { name: i.name })} onClick={() => open(i)}><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button size="sm" variant="ghost" aria-label={t('deleteNamed', { name: i.name })} onClick={() => { void confirmAsync(t('confirmDeleteIssue', { name: i.name })).then((ok) => { if (ok) remove.mutate(i.id); }); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </>}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!editing} onOpenChange={(v) => { if (!v) setEditing(null); }}>
        <DialogContent title={editing === 'new' ? t('addIssue') : t('editIssue')}>
          <Form form={form} className="space-y-3" onSubmit={(v) => save.mutate(v)}>
            <FormField form={form} name="name" label={t('name')} required>{(f) => <Input maxLength={200} {...f} />}</FormField>
            <FormField form={form} name="description" label={t('whatToShow')}>{(f) => <Textarea rows={3} maxLength={4000} {...f} />}</FormField>
            <FormRootError form={form} />
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setEditing(null)}>{tc('cancel')}</Button><SubmitButton form={form} loading={save.isPending}>{tc('save')}</SubmitButton></div>
          </Form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
