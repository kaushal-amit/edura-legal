'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronLeft, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  PLAYBOOK_SEVERITIES,
  type PlaybookDetailDTO, type PlaybookDetailP7DTO, type PlaybookRuleP7Input, type PlaybookSeverity, type RuleFallback, type RuleSourceCitation,
  type RuleUnacceptable,
} from '@edura/shared';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Skeleton, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { errText, SeverityTag } from '@/components/contracts/shared';
import { RecommendationsPanel } from '@/components/contracts/RecommendationsPanel';
// Phase 7 — D2/D6: structured rule ladders and playbook roles.
import { AbsenceSwitch, FallbackList, SourceQuotes, UnacceptableList } from '@/components/contracts/p7/RuleLadderEditor';
import { MembersPanel } from '@/components/contracts/p7/MembersPanel';

type RuleDraft = {
  key: string; id?: string; title: string; standardPosition: string; fallbacks: RuleFallback[]; unacceptable: RuleUnacceptable[];
  guidance: string; severity: PlaybookSeverity; absenceAcceptable: boolean; sources: RuleSourceCitation[];
};
let seq = 0;
const newKey = () => `r${++seq}`;

export default function PlaybookEditorPage() {
  const { playbookId } = useParams<{ playbookId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const key = ['playbook', playbookId, 'p7'] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.get<PlaybookDetailP7DTO>(`/playbooks/${playbookId}/p7`) });
  const tp = useTranslations('playbookP7');
  const me = useMe();
  const p = q.data;
  const canEdit = !!p?.canEdit;

  const [meta, setMeta] = useState({ name: '', description: '', contractType: '', partySide: '', published: false });
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [dirty, setDirty] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!p) return;
    setMeta({ name: p.name, description: p.description, contractType: p.contractType, partySide: p.partySide, published: p.published });
    setRules(p.rules.map((r) => ({
      key: newKey(), id: r.id, title: r.title, standardPosition: r.standardPosition, fallbacks: r.fallbacks,
      unacceptable: r.unacceptable, guidance: r.guidance, severity: r.severity, absenceAcceptable: r.absenceAcceptable, sources: r.sources,
    })));
    setDirty(false);
  }, [p]);

  const save = useMutation({
    mutationFn: async () => {
      await api.patch<PlaybookDetailDTO>(`/playbooks/${playbookId}`, meta);
      const body: { rules: PlaybookRuleP7Input[] } = {
        rules: rules.map((r) => ({
          ...(r.id ? { id: r.id } : {}), title: r.title.trim(), standardPosition: r.standardPosition.trim(),
          fallbacks: r.fallbacks.map((f) => ({ position: f.position.trim(), note: f.note.trim() })).filter((f) => f.position),
          unacceptable: r.unacceptable.map((u) => ({ deviation: u.deviation.trim(), reason: u.reason.trim() })).filter((u) => u.deviation),
          guidance: r.guidance, severity: r.severity, absenceAcceptable: r.absenceAcceptable, sources: r.sources,
        })),
      };
      return api.put<PlaybookDetailP7DTO>(`/playbooks/${playbookId}/p7/rules`, body);
    },
    onSuccess: (d) => {
      qc.setQueryData(key, d); void qc.invalidateQueries({ queryKey: ['playbooks'] });
      toast.success('Playbook saved');
    },
    onError: (e) => toast.error(errText(e, 'Could not save the playbook')),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/playbooks/${playbookId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['playbooks'] }); toast.success('Playbook deleted'); router.push('/contracts/playbooks'); },
    onError: (e) => toast.error(errText(e)),
  });

  const update = (k: string, patch: Partial<RuleDraft>) => { setRules((rs) => rs.map((r) => (r.key === k ? { ...r, ...patch } : r))); setDirty(true); };
  const move = (i: number, d: -1 | 1) => {
    setRules((rs) => { const n = [...rs]; const j = i + d; if (j < 0 || j >= n.length) return rs; [n[i], n[j]] = [n[j]!, n[i]!]; return n; });
    setDirty(true);
  };
  const invalid = rules.some((r) => !r.title.trim() || !r.standardPosition.trim()) || !meta.name.trim();

  if (q.isLoading) return <div className="space-y-3 p-8"><Skeleton className="h-8 w-72" /><Skeleton className="h-64 w-full" /></div>;
  if (q.isError || !p) return <EmptyState title="Playbook not found" action={<Link href="/contracts/playbooks"><Button variant="secondary">Back to playbooks</Button></Link>} />;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border px-8 pb-4 pt-5">
        <div className="min-w-0">
          <Link href="/contracts/playbooks" className="mb-2 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />Playbooks</Link>
          <h1 className="truncate font-display text-[26px]">{meta.name || 'Untitled playbook'}</h1>
          <div className="mt-1 flex gap-1.5">{!meta.published && <Badge>Draft</Badge>}{!canEdit && <Badge>Read only</Badge>}</div>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => { if (confirm('Delete this playbook? Existing findings keep their text.')) remove.mutate(); }}><Trash2 className="h-4 w-4" />Delete</Button>
            <Button onClick={() => save.mutate()} disabled={!dirty || invalid} loading={save.isPending}><Save className="h-4 w-4" />Save</Button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
        <div className="mx-auto max-w-4xl space-y-6">
          <Card className="grid grid-cols-1 gap-4 px-5 py-4 md:grid-cols-2">
            <Field label="Name" htmlFor="pname"><Input id="pname" disabled={!canEdit} value={meta.name} onChange={(e) => { setMeta({ ...meta, name: e.target.value }); setDirty(true); }} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Contract type" htmlFor="ptype"><Input id="ptype" disabled={!canEdit} value={meta.contractType} onChange={(e) => { setMeta({ ...meta, contractType: e.target.value }); setDirty(true); }} /></Field>
              <Field label="We act for" htmlFor="pside"><Input id="pside" disabled={!canEdit} value={meta.partySide} onChange={(e) => { setMeta({ ...meta, partySide: e.target.value }); setDirty(true); }} /></Field>
            </div>
            <Field label="Description" htmlFor="pdesc" className="md:col-span-2"><Textarea id="pdesc" disabled={!canEdit} value={meta.description} onChange={(e) => { setMeta({ ...meta, description: e.target.value }); setDirty(true); }} className="min-h-16" /></Field>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={meta.published} disabled={!canEdit} onCheckedChange={(v) => { setMeta({ ...meta, published: v }); setDirty(true); }} aria-label="Published" />
              Published (visible to everyone in the workspace)
            </label>
          </Card>

          {p && <RecommendationsPanel playbookId={playbookId} canEdit={canEdit} dirty={dirty} />}

          {p && <MembersPanel playbookId={playbookId} meId={me.data?.user.id} canManage={p.myRole === 'owner' || p.myRole === 'admin'} />}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-display text-lg">Rules <span className="text-sm text-fg-muted">({rules.length})</span></h2>
              {canEdit && (
                <Button variant="secondary" size="sm" onClick={() => {
                  const k = newKey();
                  setRules((rs) => [...rs, { key: k, title: '', standardPosition: '', fallbacks: [], unacceptable: [], guidance: '', severity: 'medium', absenceAcceptable: false, sources: [] }]);
                  setOpen(k); setDirty(true);
                }}><Plus className="h-3.5 w-3.5" />Add rule</Button>
              )}
            </div>
            {!rules.length && <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-fg-muted">No rules yet. Add the clause topics this playbook should check.</p>}
            <ol className="space-y-2">
              {rules.map((r, i) => {
                const expanded = open === r.key;
                return (
                  <li key={r.key}>
                    <Card className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="w-6 text-xs tabular-nums text-fg-subtle">{i + 1}.</span>
                        <button type="button" className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" onClick={() => setOpen(expanded ? null : r.key)} aria-expanded={expanded}>
                          {r.title || <span className="text-fg-subtle">Untitled rule</span>}
                        </button>
                        {r.absenceAcceptable && <Badge>{tp('rules.optional')}</Badge>}
                        <SeverityTag severity={r.severity} />
                        {canEdit && (
                          <>
                            <Button variant="ghost" size="icon" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                            <Button variant="ghost" size="icon" aria-label="Move down" disabled={i === rules.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                            <Button variant="ghost" size="icon" aria-label="Delete rule" onClick={() => { setRules((rs) => rs.filter((x) => x.key !== r.key)); setDirty(true); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                          </>
                        )}
                      </div>
                      {!expanded && r.standardPosition && <p className="ml-8 mt-1 line-clamp-2 text-xs text-fg-muted">{r.standardPosition}</p>}
                      {expanded && (
                        <div className="ml-8 mt-3 grid grid-cols-1 gap-3 md:grid-cols-[1fr_160px]">
                          <Field label="Clause topic" htmlFor={`t-${r.key}`}><Input id={`t-${r.key}`} disabled={!canEdit} value={r.title} onChange={(e) => update(r.key, { title: e.target.value })} placeholder="Limitation of liability" /></Field>
                          <Field label="Severity" htmlFor={`s-${r.key}`}>
                            <Select id={`s-${r.key}`} disabled={!canEdit} value={r.severity} onChange={(e) => update(r.key, { severity: e.target.value as PlaybookSeverity })}>
                              {PLAYBOOK_SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                            </Select>
                          </Field>
                          <Field label="Standard position" htmlFor={`sp-${r.key}`} className="md:col-span-2"><Textarea id={`sp-${r.key}`} disabled={!canEdit} value={r.standardPosition} onChange={(e) => update(r.key, { standardPosition: e.target.value })} /></Field>
                          <div className="md:col-span-2"><FallbackList idPrefix={r.key} value={r.fallbacks} disabled={!canEdit} onChange={(v) => update(r.key, { fallbacks: v })} /></div>
                          <div className="md:col-span-2"><UnacceptableList value={r.unacceptable} disabled={!canEdit} onChange={(v) => update(r.key, { unacceptable: v })} /></div>
                          <div className="md:col-span-2"><AbsenceSwitch value={r.absenceAcceptable} disabled={!canEdit} onChange={(v) => update(r.key, { absenceAcceptable: v })} /></div>
                          <Field label="Guidance" htmlFor={`g-${r.key}`} className="md:col-span-2"><Textarea id={`g-${r.key}`} disabled={!canEdit} value={r.guidance} onChange={(e) => update(r.key, { guidance: e.target.value })} className="min-h-16" /></Field>
                          <div className="md:col-span-2"><SourceQuotes sources={r.sources} /></div>
                        </div>
                      )}
                    </Card>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
