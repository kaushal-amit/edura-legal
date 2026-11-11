'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, GitMerge, MapPin, Pencil, Plus, Trash2, User } from 'lucide-react';
import { toast } from 'sonner';
import {
  CHRONOLOGY_ENTITY_KINDS,
  type ChronologyEntityDTO, type ChronologyEntityKind, type ChronologyIssueDTO,
} from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errText, stripMock } from './shared';

const KIND_ICON: Record<ChronologyEntityKind, React.ReactNode> = {
  person: <User className="h-4 w-4" />, organization: <Building2 className="h-4 w-4" />, place: <MapPin className="h-4 w-4" />,
  document: <Pencil className="h-4 w-4" />, other: <User className="h-4 w-4" />,
};
const KIND_LABEL: Record<ChronologyEntityKind, string> = { person: 'Person', organization: 'Organisation', place: 'Place', document: 'Document', other: 'Other' };

function EntityDialog({ chronologyId, entity, open, onOpenChange }: { chronologyId: string; entity: ChronologyEntityDTO | null; open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(entity?.name ?? '');
  const [kind, setKind] = useState<ChronologyEntityKind>(entity?.kind ?? 'person');
  const [description, setDescription] = useState(entity?.description ?? '');
  const [aliases, setAliases] = useState((entity?.aliases ?? []).join(', '));
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), kind, description, aliases: aliases.split(',').map((a) => a.trim()).filter(Boolean) };
      return entity ? api.patch(`/chronologies/${chronologyId}/entities/${entity.id}`, body) : api.post(`/chronologies/${chronologyId}/entities`, body);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['chronology-entities', chronologyId] }); void qc.invalidateQueries({ queryKey: ['chronology', chronologyId] }); onOpenChange(false); },
    onError: (e) => toast.error(errText(e, 'Could not save')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={entity ? 'Edit entity' : 'Add a person or entity'}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label="Name" htmlFor="ent-name"><Input id="ent-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></Field>
          <Field label="Kind" htmlFor="ent-kind">
            <Select id="ent-kind" value={kind} onChange={(e) => setKind(e.target.value as ChronologyEntityKind)}>
              {CHRONOLOGY_ENTITY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </Field>
          <Field label="Role in the matter" htmlFor="ent-desc"><Textarea id="ent-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={2000} /></Field>
          <Field label="Aliases (comma separated)" htmlFor="ent-alias" hint="Other spellings found in the documents. Re-analysis links them to this entity.">
            <Input id="ent-alias" value={aliases} onChange={(e) => setAliases(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" loading={save.isPending}>Save</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MergeDialog({ chronologyId, from, entities, onOpenChange }: { chronologyId: string; from: ChronologyEntityDTO | null; entities: ChronologyEntityDTO[]; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [intoId, setIntoId] = useState('');
  const merge = useMutation({
    mutationFn: () => api.post(`/chronologies/${chronologyId}/entities/merge`, { fromId: from!.id, intoId }),
    onSuccess: () => {
      toast.success('Entities merged');
      for (const k of ['chronology-entities', 'chronology-facts', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronologyId] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errText(e, 'Could not merge')),
  });
  return (
    <Dialog open={!!from} onOpenChange={onOpenChange}>
      <DialogContent title={`Merge ${from?.name ?? ''}`} description="Its facts move to the other entity and its name becomes an alias.">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (intoId) merge.mutate(); }}>
          <Field label="Merge into" htmlFor="merge-into">
            <Select id="merge-into" value={intoId} onChange={(e) => setIntoId(e.target.value)} required>
              <option value="">Choose…</option>
              {entities.filter((e) => e.id !== from?.id).map((e) => <option key={e.id} value={e.id}>{e.name} ({KIND_LABEL[e.kind]}, {e.factCount})</option>)}
            </Select>
          </Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={!intoId} loading={merge.isPending}><GitMerge className="h-4 w-4" />Merge</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EntitiesTab({ chronologyId, entities, canEdit, onFilter }: {
  chronologyId: string; entities: ChronologyEntityDTO[]; canEdit: boolean; onFilter(entityId: string): void;
}) {
  const qc = useQueryClient();
  const [edit, setEdit] = useState<ChronologyEntityDTO | null | 'new'>(null);
  const [merging, setMerging] = useState<ChronologyEntityDTO | null>(null);
  const [kind, setKind] = useState<'' | ChronologyEntityKind>('');
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/chronologies/${chronologyId}/entities/${id}`),
    onSuccess: () => { for (const k of ['chronology-entities', 'chronology-facts', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronologyId] }); },
    onError: (e) => toast.error(errText(e, 'Could not delete')),
  });
  const shown = entities.filter((e) => !kind || e.kind === kind);
  return (
    <div className="px-4 py-5 sm:px-6 lg:px-8">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select aria-label="Filter by kind" value={kind} onChange={(e) => setKind(e.target.value as ChronologyEntityKind | '')} className="h-9 w-44">
          <option value="">All kinds</option>
          {CHRONOLOGY_ENTITY_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Select>
        <span className="text-xs text-fg-muted">{shown.length} of {entities.length}</span>
        {canEdit && <Button variant="secondary" className="ml-auto" onClick={() => setEdit('new')}><Plus className="h-4 w-4" />Add</Button>}
      </div>
      {!shown.length ? (
        <EmptyState title="No people or entities yet" description="They are resolved from the facts when the chronology is analysed." />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((e) => (
            <li key={e.id}>
              <Card className="flex h-full flex-col gap-2 p-4">
                <div className="flex items-start gap-2">
                  <span className="mt-0.5 text-fg-subtle" aria-hidden>{KIND_ICON[e.kind]}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{e.name}</div>
                    <div className="text-xs text-fg-muted">{KIND_LABEL[e.kind]}{e.description ? ` · ${stripMock(e.description).text}` : ''}</div>
                  </div>
                  <Badge tone="accent">{e.factCount}</Badge>
                </div>
                {e.aliases.length > 0 && <div className="text-xs text-fg-subtle">Also: {e.aliases.join(', ')}</div>}
                <div className="mt-auto flex flex-wrap gap-1 pt-1">
                  <Button size="sm" variant="ghost" onClick={() => onFilter(e.id)}>Show facts</Button>
                  {canEdit && <>
                    <Button size="sm" variant="ghost" onClick={() => setEdit(e)}><Pencil className="h-3.5 w-3.5" />Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => setMerging(e)} disabled={entities.length < 2}><GitMerge className="h-3.5 w-3.5" />Merge</Button>
                    <Button size="sm" variant="ghost" aria-label={`Delete ${e.name}`} onClick={() => { if (confirm(`Delete ${e.name}? Facts stay, untagged.`)) remove.mutate(e.id); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </>}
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

export function IssuesTab({ chronologyId, issues, canEdit, onFilter }: {
  chronologyId: string; issues: ChronologyIssueDTO[]; canEdit: boolean; onFilter(issueId: string): void;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<ChronologyIssueDTO | 'new' | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const invalidate = () => { for (const k of ['chronology-issues', 'chronology-facts', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronologyId] }); };
  const save = useMutation({
    mutationFn: () => editing === 'new'
      ? api.post(`/chronologies/${chronologyId}/issues`, { name: name.trim(), description })
      : api.patch(`/chronologies/${chronologyId}/issues/${(editing as ChronologyIssueDTO).id}`, { name: name.trim(), description }),
    onSuccess: () => { invalidate(); setEditing(null); },
    onError: (e) => toast.error(errText(e, 'Could not save the issue')),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/chronologies/${chronologyId}/issues/${id}`),
    onSuccess: invalidate,
    onError: (e) => toast.error(errText(e, 'Could not delete the issue')),
  });
  const open = (i: ChronologyIssueDTO | 'new') => { setEditing(i); setName(i === 'new' ? '' : i.name); setDescription(i === 'new' ? '' : stripMock(i.description).text); };
  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="text-sm text-fg-muted">Issues organise the record. They are suggested when the chronology is first analysed; tag facts from the fact panel.</p>
        {canEdit && <Button variant="secondary" onClick={() => open('new')}><Plus className="h-4 w-4" />Add issue</Button>}
      </div>
      {!issues.length ? <EmptyState title="No issues yet" description="Run the analysis to get suggested issues, or add your own." /> : (
        <ul className="space-y-2">
          {issues.map((i) => (
            <li key={i.id}>
              <Card className="flex flex-wrap items-start gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><span className="font-medium">{i.name}</span>{i.origin === 'ai' && <Badge>Suggested</Badge>}</div>
                  {i.description && <p className="mt-0.5 text-sm text-fg-muted">{stripMock(i.description).text}</p>}
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" onClick={() => onFilter(i.id)}>{i.factCount} fact{i.factCount === 1 ? '' : 's'}</Button>
                  {canEdit && <>
                    <Button size="sm" variant="ghost" aria-label={`Edit ${i.name}`} onClick={() => open(i)}><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button size="sm" variant="ghost" aria-label={`Delete ${i.name}`} onClick={() => { if (confirm(`Delete the issue "${i.name}"? Facts stay.`)) remove.mutate(i.id); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </>}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!editing} onOpenChange={(v) => { if (!v) setEditing(null); }}>
        <DialogContent title={editing === 'new' ? 'Add issue' : 'Edit issue'}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
            <Field label="Name" htmlFor="iss-name"><Input id="iss-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required /></Field>
            <Field label="What has to be shown" htmlFor="iss-desc"><Textarea id="iss-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button><Button type="submit" loading={save.isPending}>Save</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
