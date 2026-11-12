'use client';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { History, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  ORG_CONTEXT_MAX_SECTIONS, ORG_CONTEXT_SECTION_MAX_CHARS, type OrgContextDTO, type OrgContextSectionInput, type OrgContextVersionDTO,
} from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, Field, Input, Skeleton, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

/**
 * Phase 8 - H1 (admin): the organisation context document. Priorities, standard positions, risk appetite and approval
 * thresholds, applied to Assist, playbook review, contract review and the Word and Outlook add-ins. Every change is a version.
 */
export function OrgContextSection() {
  const t = useTranslations('orgContextP8');
  const qc = useQueryClient();
  const doc = useQuery({ queryKey: ['org-context'], queryFn: () => api.get<OrgContextDTO>('/org-context') });
  const [title, setTitle] = useState('');
  const [sections, setSections] = useState<OrgContextSectionInput[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [note, setNote] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  useEffect(() => {
    const d = doc.data;
    if (!d) return;
    setTitle(d.title);
    setEnabled(d.enabled);
    // The first time, start from the template so admins see what to write.
    setSections(d.exists ? d.sections : d.template.map((s) => ({ key: s.key, title: s.title, body: '' })));
  }, [doc.data]);

  const dirty = useMemo(() => {
    const d = doc.data;
    if (!d) return false;
    return title !== d.title || enabled !== d.enabled || JSON.stringify(sections) !== JSON.stringify(d.exists ? d.sections : d.template.map((s) => ({ key: s.key, title: s.title, body: '' })));
  }, [doc.data, title, enabled, sections]);

  const save = useMutation({
    mutationFn: () => api.put<OrgContextDTO>('/org-context', { title: title.trim() || 'Organisation context', sections, enabled, note: note.trim() || undefined }),
    onSuccess: (d) => { qc.setQueryData(['org-context'], d); void qc.invalidateQueries({ queryKey: ['org-context', 'versions'] }); setNote(''); toast.success(t('saved', { version: d.version })); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (doc.isLoading) return <Skeleton className="h-64 w-full rounded-lg" />;
  if (!doc.data) return <p className="text-sm text-fg-muted">{t('loadError')}</p>;
  const hints = new Map(doc.data.template.map((s) => [s.key, s.hint]));
  const update = (i: number, patch: Partial<OrgContextSectionInput>) => setSections((cur) => cur.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const addSection = () => {
    let n = sections.length + 1;
    while (sections.some((s) => s.key === `custom_${n}`)) n++;
    setSections((cur) => [...cur, { key: `custom_${n}`, title: '', body: '' }]);
  };
  const valid = sections.every((s) => s.title.trim());

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl">{t('title')}</h2>
          <p className="mt-1 text-sm text-fg-muted">{t('subtitle')}</p>
        </div>
        {doc.data.exists && (
          <Button variant="secondary" size="sm" onClick={() => setHistoryOpen(true)}><History className="h-3.5 w-3.5" />{t('history')}</Button>
        )}
      </div>

      <Card className="flex items-start justify-between gap-4 p-5">
        <div>
          <h3 className="text-sm font-medium">{t('enabled')}</h3>
          <p className="mt-1 text-xs text-fg-muted">{t('enabledHint')}</p>
        </div>
        <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t('enabled')} />
      </Card>

      <Card className="space-y-4 p-5">
        <Field label={t('docTitle')} htmlFor="orgctx-title">
          <Input id="orgctx-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
        </Field>
        {sections.map((s, i) => (
          <div key={s.key} className="space-y-1.5 border-t border-border pt-4 first:border-t-0 first:pt-0">
            <div className="flex items-center gap-2">
              <Input aria-label={t('sectionTitle')} value={s.title} onChange={(e) => update(i, { title: e.target.value })} maxLength={120} className="h-8 flex-1 text-sm font-medium" />
              <Button variant="ghost" size="icon" aria-label={t('removeSection', { title: s.title || s.key })} onClick={() => setSections((cur) => cur.filter((_, j) => j !== i))}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            {hints.get(s.key) && <p className="text-xs text-fg-subtle">{hints.get(s.key)}</p>}
            <Textarea
              aria-label={s.title || s.key} rows={5} value={s.body} maxLength={ORG_CONTEXT_SECTION_MAX_CHARS}
              onChange={(e) => update(i, { body: e.target.value })} placeholder={t('bodyPlaceholder')}
            />
            <p className="text-right text-[11px] tabular-nums text-fg-subtle">{s.body.length} / {ORG_CONTEXT_SECTION_MAX_CHARS}</p>
          </div>
        ))}
        <Button variant="ghost" size="sm" onClick={addSection} disabled={sections.length >= ORG_CONTEXT_MAX_SECTIONS}><Plus className="h-3.5 w-3.5" />{t('addSection')}</Button>
      </Card>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-[240px] flex-1">
          <Field label={t('note')} htmlFor="orgctx-note" hint={doc.data.exists ? t('current', { version: doc.data.version, name: doc.data.updatedByName ?? '' }) : t('notSaved')}>
            <Input id="orgctx-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={t('notePlaceholder')} />
          </Field>
        </div>
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty || !valid}>{t('save')}</Button>
      </div>
      <HistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} />
    </div>
  );
}

function HistoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('orgContextP8');
  const qc = useQueryClient();
  const versions = useQuery({ queryKey: ['org-context', 'versions'], queryFn: () => api.get<OrgContextVersionDTO[]>('/org-context/versions'), enabled: open });
  const restore = useMutation({
    mutationFn: (v: number) => api.post<OrgContextDTO>(`/org-context/versions/${v}/restore`),
    onSuccess: (d) => { qc.setQueryData(['org-context'], d); void qc.invalidateQueries({ queryKey: ['org-context', 'versions'] }); toast.success(t('restored', { version: d.version })); onOpenChange(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('history')} description={t('historyHint')} className="max-w-[640px]">
        {versions.isLoading && <Skeleton className="h-32 w-full" />}
        <ul className="divide-y divide-border rounded-md border border-border">
          {(versions.data ?? []).map((v, i) => (
            <li key={v.version} className="flex items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                  {t('version', { version: v.version })}
                  {i === 0 && <Badge tone="accent">{t('latest')}</Badge>}
                </div>
                <p className="text-xs text-fg-muted">{new Date(v.createdAt).toLocaleString()}{v.createdByName ? ` · ${v.createdByName}` : ''}{v.note ? ` · ${v.note}` : ''}</p>
              </div>
              {i > 0 && (
                <Button variant="secondary" size="sm" loading={restore.isPending && restore.variables === v.version}
                  onClick={() => { if (window.confirm(t('restoreConfirm', { version: v.version }))) restore.mutate(v.version); }}>{t('restore')}</Button>
              )}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
