'use client';
import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, FileText, Pencil, RotateCcw, Tag, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { cellRefFromQuote,
  CHRONOLOGY_SIGNIFICANCE, formatChronologyDate,
  type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyFactStatus, type ChronologyIssueDTO, type ChronologySignificance, type Citation,
} from '@edura/shared';
import { Badge, Button, Checkbox, Input, Popover, PopoverContent, PopoverTrigger, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { errorMessage } from '@/lib/hooks';
import { api } from '@/lib/api';
import { errText, FactStatusBadge, SIGNIFICANCE_META, SignificanceBadge, stripMock } from './shared';
import { confirmAsync } from '@/components/common/confirm';

function TagPicker({ label, options, selected, onChange, disabled }: {
  label: string; options: { id: string; name: string }[]; selected: string[]; onChange: (ids: string[]) => void; disabled?: boolean;
}) {
  const t = useTranslations('chronologies.factPanel');
  const [q, setQ] = useState('');
  const sel = new Set(selected);
  const shown = options.filter((o) => !q.trim() || o.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" disabled={disabled} aria-label={t('editLabel', { label: label.toLowerCase() })}><Tag className="h-3.5 w-3.5" />{t('edit')}</Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2" align="end">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('findLabel', { label: label.toLowerCase() })} className="mb-2 h-8" aria-label={t('findLabel', { label: label.toLowerCase() })} />
        <div className="max-h-56 space-y-0.5 overflow-auto">
          {shown.length ? shown.map((o) => (
            <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-surface-2">
              <Checkbox checked={sel.has(o.id)} onCheckedChange={(v) => onChange(v === true ? [...selected, o.id] : selected.filter((x) => x !== o.id))} />
              <span className="truncate">{o.name}</span>
            </label>
          )) : <p className="px-1.5 py-2 text-xs text-fg-muted">{t('nothingToPick')}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function FactPanel({ chronologyId, fact, entities, issues, canEdit, onChange, onDeleted, onCite, onClose }: {
  chronologyId: string; fact: ChronologyFactDTO; entities: ChronologyEntityDTO[]; issues: ChronologyIssueDTO[]; canEdit: boolean;
  onChange(f: ChronologyFactDTO): void; onDeleted(id: string): void; onCite(c: Citation, all: Citation[]): void; onClose?: () => void;
}) {
  const t = useTranslations('chronologies.factPanel');
  const tc = useTranslations('common');
  const ts = useTranslations('chronologies.shared');
  const [editing, setEditing] = useState(false);
  // Same limits as the API (UpdateChronologyFactSchema); the date is YYYY, YYYY-MM or YYYY-MM-DD.
  const schema = useMemo(() => z.object({
    description: z.string().trim().min(1).max(4000),
    dateIso: z.string().trim().regex(/^(\d{4}(-\d{2}(-\d{2})?)?)?$/, t('dateInvalid')),
    dateText: z.string().max(200),
  }), [t]);
  const form = useZodForm(schema, { defaultValues: { description: '', dateIso: '', dateText: '' } });
  useEffect(() => { setEditing(false); }, [fact.id]);
  const startEdit = () => { form.reset({ description: stripMock(fact.description).text, dateIso: fact.dateIso ?? '', dateText: fact.dateText }); setEditing(true); };

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<ChronologyFactDTO>(`/chronologies/${chronologyId}/facts/${fact.id}`, body),
    onSuccess: (f) => { onChange(f); setEditing(false); },
    onError: (e) => { if (editing) form.setError('root', { message: errorMessage(e) }); else toast.error(errText(e, t('updateError'))); },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/chronologies/${chronologyId}/facts/${fact.id}`),
    onSuccess: () => { onDeleted(fact.id); toast.success(t('deleted')); },
    onError: (e) => toast.error(errText(e, t('deleteError'))),
  });
  // Optimistic: show the new status at once, put the old fact back if the API refuses.
  const setStatus = (status: ChronologyFactStatus) => {
    const before = fact;
    onChange({ ...fact, status });
    patch.mutate({ status }, { onError: () => onChange(before) });
  };
  const { text, mock } = stripMock(fact.description);
  const entityById = new Map(entities.map((e) => [e.id, e]));
  const issueById = new Map(issues.map((i) => [i.id, i]));

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-display text-xl tabular-nums text-fg">{formatChronologyDate(fact.dateIso, fact.datePrecision)}</div>
          {fact.dateText && <div className="text-xs text-fg-muted">{t('asStatedQuoted', { text: fact.dateText })}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <FactStatusBadge value={fact.status} />
          {onClose && <Button variant="ghost" size="icon" aria-label={t('closeFact')} onClick={onClose}><X className="h-4 w-4" /></Button>}
        </div>
      </div>

      {editing ? (
        <Form form={form} className="space-y-3" onSubmit={(v) => patch.mutateAsync({ description: v.description, dateIso: v.dateIso || null, dateText: v.dateText }).catch(() => undefined)}>
          <FormField form={form} name="description" label={t('fact')} required>{(f) => <Textarea rows={4} maxLength={4000} {...f} />}</FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField form={form} name="dateIso" label={t('dateLabel')}>{(f) => <Input placeholder={t('undated')} {...f} />}</FormField>
            <FormField form={form} name="dateText" label={t('dateAsStated')}>{(f) => <Input maxLength={200} {...f} />}</FormField>
          </div>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={patch.isPending}>{tc('save')}</SubmitButton>
          </div>
        </Form>
      ) : (
        <div>
          <p className="text-base leading-relaxed">{text}</p>
          {mock && <Badge className="mt-1">{t('mockOutput')}</Badge>}
        </div>
      )}

      {canEdit && !editing && (
        <div className="flex flex-wrap gap-2">
          {fact.status !== 'accepted' && <Button size="sm" onClick={() => setStatus('accepted')} loading={patch.isPending}><Check className="h-3.5 w-3.5" />{t('accept')} <kbd className="ml-1 hidden text-[10px] opacity-70 sm:inline">A</kbd></Button>}
          {fact.status !== 'rejected' && <Button size="sm" variant="secondary" onClick={() => setStatus('rejected')}><X className="h-3.5 w-3.5" />{t('reject')} <kbd className="ml-1 hidden text-[10px] opacity-70 sm:inline">R</kbd></Button>}
          {fact.status !== 'proposed' && <Button size="sm" variant="ghost" onClick={() => setStatus('proposed')}><RotateCcw className="h-3.5 w-3.5" />{t('backToProposed')}</Button>}
          <Button size="sm" variant="ghost" onClick={startEdit}><Pencil className="h-3.5 w-3.5" />{t('edit')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { void confirmAsync(t('confirmDelete')).then((ok) => { if (ok) remove.mutate(); }); }}><Trash2 className="h-3.5 w-3.5" />{tc('delete')}</Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <div className="eyebrow mb-1 ">{t('significance')}</div>
          {canEdit ? (
            <Select aria-label={t('significance')} value={fact.significance} className="h-8 w-40" onChange={(e) => patch.mutate({ significance: e.target.value as ChronologySignificance })}>
              {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{ts(`significance.${SIGNIFICANCE_META[s].key}`)}</option>)}
            </Select>
          ) : <SignificanceBadge value={fact.significance} />}
        </div>
        <div>
          <div className="eyebrow mb-1 ">{t('origin')}</div>
          <div className="text-sm text-fg-muted">{fact.origin === 'manual' ? t('addedManually') : t('extractedByAi')}{fact.editedBy ? ` · ${t('edited')}` : ''}</div>
        </div>
      </div>

      {(['entities', 'issues'] as const).map((kindKey) => {
        const isEnt = kindKey === 'entities';
        const label = t(isEnt ? 'peopleEntities' : 'issues');
        const ids = isEnt ? fact.entityIds : fact.issueIds;
        const options = isEnt ? entities.map((e) => ({ id: e.id, name: e.name })) : issues.map((i) => ({ id: i.id, name: i.name }));
        return (
          <div key={kindKey}>
            <div className="mb-1 flex items-center justify-between">
              <span className="eyebrow ">{label}</span>
              {canEdit && <TagPicker label={label} options={options} selected={ids} onChange={(next) => patch.mutate(isEnt ? { entityIds: next } : { issueIds: next })} />}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ids.length ? ids.map((id) => <Badge key={id} variant="outline">{(isEnt ? entityById.get(id)?.name : issueById.get(id)?.name) ?? '…'}</Badge>)
                : <span className="text-sm text-fg-muted">{t('none')}</span>}
            </div>
          </div>
        );
      })}

      <div>
        <div className="eyebrow mb-2 ">{t('sources', { count: fact.citations.length })}</div>
        {fact.citations.length ? (
          <ul className="space-y-2">
            {fact.citations.map((c) => (
              <li key={`${c.index}-${c.quote.slice(0, 20)}`} className="rounded-lg border border-border bg-surface-raised p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-muted">
                  <FileText className="h-3.5 w-3.5" />
                  <span className="truncate">{c.target.kind === 'file' ? c.target.fileName : c.target.title}</span>
                  {c.target.kind === 'file' && /\.(xlsx|xls|xlsm|csv)$/i.test(c.target.fileName ?? '') && cellRefFromQuote(c.quote)
                    ? <span>{cellRefFromQuote(c.quote)!.ref}</span>
                    : c.target.kind === 'file' && c.target.page ? <span>{t('page', { page: c.target.page })}</span> : null}
                </div>
                <blockquote className="border-l-2 border-accent/60 pl-3 font-display text-ui leading-relaxed text-fg">{c.quote}</blockquote>
                <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => onCite(c, fact.citations)}>{t('viewInSource')}</Button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-fg-muted">{t('noSource')}</p>}
      </div>
    </div>
  );
}
