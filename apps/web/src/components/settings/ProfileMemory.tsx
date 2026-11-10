'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Brain, Check, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react';
import type { MeDTO, MemoryDTO, ModelTier } from '@edura/shared';
import { api } from '@/lib/api';
import { TIER_LABELS } from '@/lib/assist';
import { errorMessage, useTheme } from '@/lib/hooks';
import { Badge, Button, Card, EmptyState, Select, Skeleton, Textarea } from '@/components/ui';

export function SectionHeading({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="font-display text-xl">{title}</h2>
        {description && <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:gap-6">
      <dt className="w-40 shrink-0 text-xs font-medium text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

export function ProfileSection({ me }: { me: MeDTO }) {
  const { theme, setTheme } = useTheme();
  return (
    <div className="flex flex-col gap-8">
      <section>
        <SectionHeading title="Profile" description="Your account in this workspace." />
        <Card>
          <dl className="divide-y divide-border">
            <Row label="Name">{me.user.name}</Row>
            <Row label="Email">{me.user.email}</Row>
            <Row label="Role"><Badge tone="accent" className="capitalize">{me.role}</Badge></Row>
            <Row label="Workspace">{me.workspace.name}</Row>
            <Row label="Data region">{me.workspace.region}</Row>
            <Row label="Appearance">
              <Select value={theme} onChange={(e) => setTheme(e.target.value === 'dark' ? 'dark' : 'light')} aria-label="Theme" className="w-40">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </Select>
            </Row>
          </dl>
        </Card>
      </section>
      <section>
        <SectionHeading title="Models" description="The model behind each tier. Your workspace admin decides which tiers are available." />
        <Card>
          <dl className="divide-y divide-border">
            {(Object.keys(TIER_LABELS) as ModelTier[]).map((t) => (
              <Row key={t} label={TIER_LABELS[t].label}>
                <span className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-surface-2 px-1.5 py-0.5 text-xs">{me.models[t]}</code>
                  {me.settings.allowedModelTiers.includes(t) ? <Badge tone="positive">Enabled</Badge> : <Badge>Not enabled</Badge>}
                  {me.mockLlm && <Badge tone="caution">Mock responses</Badge>}
                </span>
              </Row>
            ))}
          </dl>
        </Card>
      </section>
    </div>
  );
}

const CATEGORIES = [
  { id: 'drafting', label: 'Drafting' },
  { id: 'style', label: 'Style' },
  { id: 'jurisdiction', label: 'Jurisdiction' },
  { id: 'output', label: 'Output format' },
  { id: 'other', label: 'Other' },
] as const;
const categoryLabel = (id: string) => CATEGORIES.find((c) => c.id === id)?.label ?? id;

export function MemorySection({ me }: { me: MeDTO }) {
  const qc = useQueryClient();
  const memories = useQuery({ queryKey: ['memories'], queryFn: () => api.get<MemoryDTO[]>('/memories') });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const readOnly = me.role === 'viewer';
  const refresh = () => qc.invalidateQueries({ queryKey: ['memories'] });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/memories/${id}`),
    onSuccess: () => { toast.success('Memory removed'); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section>
      <SectionHeading
        title="Memory"
        description="Preferences the assistant applies to your work: drafting conventions, tone, default jurisdiction, output format. Only you can see and edit these."
        actions={!readOnly && !adding && <Button onClick={() => { setAdding(true); setEditing(null); }}><Plus className="h-4 w-4" /> Add memory</Button>}
      />
      {!me.settings.memoryEnabled && (
        <div className="mb-4 rounded-md bg-caution-soft px-3 py-2 text-[13px] text-caution">
          Memory is turned off for this workspace, so these preferences are not applied to answers at the moment.
        </div>
      )}
      {adding && (
        <Card className="mb-3 p-4">
          <MemoryForm onDone={() => { setAdding(false); refresh(); }} onCancel={() => setAdding(false)} />
        </Card>
      )}
      {memories.isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>}
      {memories.isError && <EmptyState title="Memories could not be loaded" description={errorMessage(memories.error)} action={<Button variant="outline" onClick={() => memories.refetch()}>Retry</Button>} />}
      {memories.data?.length === 0 && !adding && (
        <Card>
          <EmptyState
            icon={<Brain className="h-7 w-7" />}
            title="Nothing remembered yet"
            description='Add a preference such as "Use English law defined terms and British spelling" and the assistant will follow it in every thread.'
            action={!readOnly && <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add memory</Button>}
          />
        </Card>
      )}
      {memories.data && memories.data.length > 0 && (
        <Card>
          <ul className="divide-y divide-border">
            {memories.data.map((m) => (
              <li key={m.id} className="px-4 py-3">
                {editing === m.id ? (
                  <MemoryForm memory={m} onDone={() => { setEditing(null); refresh(); }} onCancel={() => setEditing(null)} />
                ) : (
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.content}</p>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Badge>{categoryLabel(m.category)}</Badge>
                        {m.source === 'suggested' && <Badge tone="accent"><Sparkles className="h-3 w-3" /> Suggested by Edura</Badge>}
                      </div>
                    </div>
                    {!readOnly && (
                      <div className="flex shrink-0 gap-0.5">
                        <Button variant="ghost" size="icon" aria-label="Edit memory" onClick={() => { setEditing(m.id); setAdding(false); }}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button variant="ghost" size="icon" aria-label="Delete memory" disabled={remove.isPending} onClick={() => remove.mutate(m.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}

function MemoryForm({ memory, onDone, onCancel }: { memory?: MemoryDTO; onDone: () => void; onCancel: () => void }) {
  const [content, setContent] = useState(memory?.content ?? '');
  const [category, setCategory] = useState(memory?.category ?? 'drafting');
  const save = useMutation({
    mutationFn: () => {
      const body = { content: content.trim(), category };
      return memory ? api.patch<MemoryDTO>(`/memories/${memory.id}`, body) : api.post<MemoryDTO>('/memories', body);
    },
    onSuccess: () => { toast.success(memory ? 'Memory updated' : 'Memory added'); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (content.trim()) save.mutate(); }} className="flex flex-col gap-3">
      <Textarea autoFocus rows={3} maxLength={2000} value={content} onChange={(e) => setContent(e.target.value)} aria-label="Memory" placeholder="e.g. Prefer concise answers with a short conclusion first, then the supporting analysis." />
      <div className="flex flex-wrap items-center gap-2">
        <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category" className="w-44">
          {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select>
        <span className="text-xs text-fg-subtle">{content.length} / 2,000</span>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}><X className="h-3.5 w-3.5" /> Cancel</Button>
          <Button type="submit" size="sm" loading={save.isPending} disabled={!content.trim()}><Check className="h-3.5 w-3.5" /> Save</Button>
        </div>
      </div>
    </form>
  );
}
