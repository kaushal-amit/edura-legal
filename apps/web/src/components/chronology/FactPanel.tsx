'use client';
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, FileText, Pencil, RotateCcw, Tag, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { cellRefFromQuote,
  CHRONOLOGY_SIGNIFICANCE, formatChronologyDate,
  type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyFactStatus, type ChronologyIssueDTO, type ChronologySignificance, type Citation,
} from '@edura/shared';
import { Badge, Button, Checkbox, Field, Input, Popover, PopoverContent, PopoverTrigger, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errText, FactStatusBadge, SIGNIFICANCE_META, SignificanceBadge, stripMock } from './shared';

function TagPicker({ label, options, selected, onChange, disabled }: {
  label: string; options: { id: string; name: string }[]; selected: string[]; onChange: (ids: string[]) => void; disabled?: boolean;
}) {
  const [q, setQ] = useState('');
  const sel = new Set(selected);
  const shown = options.filter((o) => !q.trim() || o.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" disabled={disabled} aria-label={`Edit ${label.toLowerCase()}`}><Tag className="h-3.5 w-3.5" />Edit</Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2" align="end">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find ${label.toLowerCase()}`} className="mb-2 h-8" aria-label={`Find ${label.toLowerCase()}`} />
        <div className="max-h-56 space-y-0.5 overflow-auto">
          {shown.length ? shown.map((o) => (
            <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-surface-2">
              <Checkbox checked={sel.has(o.id)} onCheckedChange={(v) => onChange(v === true ? [...selected, o.id] : selected.filter((x) => x !== o.id))} />
              <span className="truncate">{o.name}</span>
            </label>
          )) : <p className="px-1.5 py-2 text-xs text-fg-muted">Nothing to pick.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function FactPanel({ chronologyId, fact, entities, issues, canEdit, onChange, onDeleted, onCite, onClose }: {
  chronologyId: string; fact: ChronologyFactDTO; entities: ChronologyEntityDTO[]; issues: ChronologyIssueDTO[]; canEdit: boolean;
  onChange(f: ChronologyFactDTO): void; onDeleted(id: string): void; onCite(c: Citation, all: Citation[]): void; onClose?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState('');
  const [dateIso, setDateIso] = useState('');
  const [dateText, setDateText] = useState('');
  useEffect(() => { setEditing(false); }, [fact.id]);
  const startEdit = () => { setDescription(stripMock(fact.description).text); setDateIso(fact.dateIso ?? ''); setDateText(fact.dateText); setEditing(true); };

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<ChronologyFactDTO>(`/chronologies/${chronologyId}/facts/${fact.id}`, body),
    onSuccess: (f) => { onChange(f); setEditing(false); },
    onError: (e) => toast.error(errText(e, 'Could not update the fact')),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/chronologies/${chronologyId}/facts/${fact.id}`),
    onSuccess: () => { onDeleted(fact.id); toast.success('Fact deleted'); },
    onError: (e) => toast.error(errText(e, 'Could not delete the fact')),
  });
  const setStatus = (status: ChronologyFactStatus) => patch.mutate({ status });
  const { text, mock } = stripMock(fact.description);
  const entityById = new Map(entities.map((e) => [e.id, e]));
  const issueById = new Map(issues.map((i) => [i.id, i]));
  const dateOk = !dateIso || /^\d{4}(-\d{2}(-\d{2})?)?$/.test(dateIso);

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{formatChronologyDate(fact.dateIso, fact.datePrecision)}</div>
          {fact.dateText && <div className="text-xs text-fg-muted">As stated: “{fact.dateText}”</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <FactStatusBadge value={fact.status} />
          {onClose && <Button variant="ghost" size="icon" aria-label="Close fact" onClick={onClose}><X className="h-4 w-4" /></Button>}
        </div>
      </div>

      {editing ? (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          if (!dateOk || !description.trim()) return;
          patch.mutate({ description: description.trim(), dateIso: dateIso || null, dateText });
        }}>
          <Field label="Fact" htmlFor="fact-desc"><Textarea id="fact-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={4000} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date (YYYY-MM-DD, YYYY-MM or YYYY)" htmlFor="fact-date" hint={dateOk ? undefined : <span className="text-negative">Use YYYY-MM-DD, YYYY-MM or YYYY</span>}>
              <Input id="fact-date" value={dateIso} onChange={(e) => setDateIso(e.target.value.trim())} placeholder="Undated" />
            </Field>
            <Field label="Date as stated" htmlFor="fact-datetext"><Input id="fact-datetext" value={dateText} onChange={(e) => setDateText(e.target.value)} maxLength={200} /></Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            <Button type="submit" loading={patch.isPending} disabled={!dateOk || !description.trim()}>Save</Button>
          </div>
        </form>
      ) : (
        <div>
          <p className="text-[15px] leading-relaxed">{text}</p>
          {mock && <Badge className="mt-1">mock output</Badge>}
        </div>
      )}

      {canEdit && !editing && (
        <div className="flex flex-wrap gap-2">
          {fact.status !== 'accepted' && <Button size="sm" onClick={() => setStatus('accepted')} loading={patch.isPending}><Check className="h-3.5 w-3.5" />Accept <kbd className="ml-1 hidden text-[10px] opacity-70 sm:inline">A</kbd></Button>}
          {fact.status !== 'rejected' && <Button size="sm" variant="secondary" onClick={() => setStatus('rejected')}><X className="h-3.5 w-3.5" />Reject <kbd className="ml-1 hidden text-[10px] opacity-70 sm:inline">R</kbd></Button>}
          {fact.status !== 'proposed' && <Button size="sm" variant="ghost" onClick={() => setStatus('proposed')}><RotateCcw className="h-3.5 w-3.5" />Back to proposed</Button>}
          <Button size="sm" variant="ghost" onClick={startEdit}><Pencil className="h-3.5 w-3.5" />Edit</Button>
          <Button size="sm" variant="ghost" onClick={() => { if (confirm('Delete this fact?')) remove.mutate(); }}><Trash2 className="h-3.5 w-3.5" />Delete</Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Significance</div>
          {canEdit ? (
            <Select aria-label="Significance" value={fact.significance} className="h-8 w-40" onChange={(e) => patch.mutate({ significance: e.target.value as ChronologySignificance })}>
              {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{SIGNIFICANCE_META[s].label}</option>)}
            </Select>
          ) : <SignificanceBadge value={fact.significance} />}
        </div>
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Origin</div>
          <div className="text-sm text-fg-muted">{fact.origin === 'manual' ? 'Added manually' : 'Extracted by AI'}{fact.editedBy ? ' · edited' : ''}</div>
        </div>
      </div>

      {(['People & entities', 'Issues'] as const).map((label) => {
        const isEnt = label !== 'Issues';
        const ids = isEnt ? fact.entityIds : fact.issueIds;
        const options = isEnt ? entities.map((e) => ({ id: e.id, name: e.name })) : issues.map((i) => ({ id: i.id, name: i.name }));
        return (
          <div key={label}>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
              {canEdit && <TagPicker label={label} options={options} selected={ids} onChange={(next) => patch.mutate(isEnt ? { entityIds: next } : { issueIds: next })} />}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ids.length ? ids.map((id) => <Badge key={id}>{(isEnt ? entityById.get(id)?.name : issueById.get(id)?.name) ?? '…'}</Badge>)
                : <span className="text-sm text-fg-muted">None</span>}
            </div>
          </div>
        );
      })}

      <div>
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Sources ({fact.citations.length})</div>
        {fact.citations.length ? (
          <ul className="space-y-2">
            {fact.citations.map((c) => (
              <li key={`${c.index}-${c.quote.slice(0, 20)}`} className="rounded-[var(--radius)] border border-border bg-surface-2 p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-muted">
                  <FileText className="h-3.5 w-3.5" />
                  <span className="truncate">{c.target.kind === 'file' ? c.target.fileName : c.target.title}</span>
                  {c.target.kind === 'file' && /\.(xlsx|xls|xlsm|csv)$/i.test(c.target.fileName ?? '') && cellRefFromQuote(c.quote)
                    ? <span>{cellRefFromQuote(c.quote)!.ref}</span>
                    : c.target.kind === 'file' && c.target.page ? <span>p. {c.target.page}</span> : null}
                </div>
                <blockquote className="border-l-2 border-accent pl-2 text-[13px] italic leading-snug">{c.quote}</blockquote>
                <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => onCite(c, fact.citations)}>View in source</Button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-fg-muted">This fact has no source passage.</p>}
      </div>
    </div>
  );
}
