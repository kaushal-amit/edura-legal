'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Star, Trash2 } from 'lucide-react';
import { SOURCE_FILTER_FIELDS, type KnowledgeSourceId, type SourceFilterDTO, type SourceFilterValues } from '@edura/shared';
import { api } from '@/lib/api';
import { useSourceFilters } from '@/lib/assist-p7';
import { errorMessage, useSources } from '@/lib/hooks';
import { Button, Checkbox, Dialog, DialogContent, Field, Input } from '@/components/ui';

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** A3 — manage the saved filters of one knowledge source (create, set default, delete). */
export function SourceFiltersDialog({ sourceId, onClose }: { sourceId: KnowledgeSourceId; onClose: () => void }) {
  const t = useTranslations('assistP7.filters');
  const qc = useQueryClient();
  const filters = useSourceFilters();
  const sources = useSources();
  const fields = SOURCE_FILTER_FIELDS[sourceId];
  const mine = (filters.data ?? []).filter((f) => f.sourceId === sourceId);
  const sourceName = sources.data?.find((s) => s.id === sourceId)?.name ?? sourceId;
  const [name, setName] = useState('');
  const [court, setCourt] = useState('');
  const [forms, setForms] = useState('');
  const [domains, setDomains] = useState('');
  // Phase 8 — G: preferred / blocked web domains.
  const tp8 = useTranslations('assistP8.domains');
  const [preferred, setPreferred] = useState('');
  const [blocked, setBlocked] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [isDefault, setIsDefault] = useState(mine.length === 0);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['source-filters'] });

  async function create() {
    const values: SourceFilterValues = {};
    if (fields.includes('court') && court.trim()) values.court = court.trim();
    if (fields.includes('forms') && list(forms).length) values.forms = list(forms);
    if (fields.includes('domains') && list(domains).length) values.domains = list(domains);
    if (fields.includes('preferredDomains') && list(preferred).length) values.preferredDomains = list(preferred);
    if (fields.includes('blockedDomains') && list(blocked).length) values.blockedDomains = list(blocked);
    if (fields.includes('dateFrom') && dateFrom) values.dateFrom = dateFrom;
    if (fields.includes('dateTo') && dateTo) values.dateTo = dateTo;
    setBusy(true);
    try {
      await api.post('/source-filters', { sourceId, name: name.trim(), filters: values, isDefault });
      setName(''); setCourt(''); setForms(''); setDomains(''); setDateFrom(''); setDateTo(''); setPreferred(''); setBlocked('');
      await refresh();
      toast.success(t('saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function makeDefault(f: SourceFilterDTO) {
    try { await api.patch(`/source-filters/${f.id}`, { isDefault: !f.isDefault }); await refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }
  async function remove(f: SourceFilterDTO) {
    try { await api.del(`/source-filters/${f.id}`); await refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }

  const describe = (v: SourceFilterValues) => [
    v.court && `${t('court')}: ${v.court}`,
    v.forms?.length && `${t('forms')}: ${v.forms.join(', ')}`,
    v.domains?.length && `${t('domains')}: ${v.domains.join(', ')}`,
    v.preferredDomains?.length && `${tp8('preferred')}: ${v.preferredDomains.join(', ')}`,
    v.blockedDomains?.length && `${tp8('blocked')}: ${v.blockedDomains.join(', ')}`,
    (v.dateFrom || v.dateTo) && `${v.dateFrom ?? '…'} – ${v.dateTo ?? '…'}`,
  ].filter(Boolean).join(' · ');

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t('dialogTitle', { source: sourceName })} description={t('dialogHint')}>
        <div className="space-y-1">
          {mine.length === 0 && <p className="text-sm text-fg-muted">{t('emptyList')}</p>}
          {mine.map((f) => (
            <div key={f.id} className="flex items-center gap-2 rounded-md border border-border px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">{f.name}</div>
                <div className="truncate text-xs text-fg-subtle">{describe(f.filters) || t('noValues')}</div>
              </div>
              <Button size="sm" variant={f.isDefault ? 'secondary' : 'ghost'} onClick={() => makeDefault(f)} aria-pressed={f.isDefault}>
                <Star className={f.isDefault ? 'h-3.5 w-3.5 fill-current' : 'h-3.5 w-3.5'} /> {f.isDefault ? t('default') : t('makeDefault')}
              </Button>
              <Button size="icon" variant="ghost" aria-label={t('delete')} onClick={() => remove(f)}><Trash2 className="h-3.5 w-3.5" /></Button>
            </div>
          ))}
        </div>
        <form method="post" className="mt-5 space-y-3 border-t border-border pt-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <h3 className="text-sm font-medium">{t('new')}</h3>
          <Field label={t('name')} htmlFor="sf-name"><Input id="sf-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></Field>
          {fields.includes('court') && <Field label={t('court')} hint={t('courtHint')} htmlFor="sf-court"><Input id="sf-court" value={court} onChange={(e) => setCourt(e.target.value)} placeholder="scotus ca9" /></Field>}
          {fields.includes('forms') && <Field label={t('forms')} hint={t('formsHint')} htmlFor="sf-forms"><Input id="sf-forms" value={forms} onChange={(e) => setForms(e.target.value)} placeholder="10-K, 8-K" /></Field>}
          {fields.includes('domains') && <Field label={t('domains')} hint={t('domainsHint')} htmlFor="sf-domains"><Input id="sf-domains" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="eur-lex.europa.eu, sec.gov" /></Field>}
          {fields.includes('preferredDomains') && <Field label={tp8('preferred')} hint={tp8('preferredHint')} htmlFor="sf-pref"><Input id="sf-pref" value={preferred} onChange={(e) => setPreferred(e.target.value)} placeholder="law.cornell.edu, gov.uk" /></Field>}
          {fields.includes('blockedDomains') && <Field label={tp8('blocked')} hint={tp8('blockedHint')} htmlFor="sf-block"><Input id="sf-block" value={blocked} onChange={(e) => setBlocked(e.target.value)} placeholder="example-content-farm.com" /></Field>}
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('dateFrom')} htmlFor="sf-from"><Input id="sf-from" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} /></Field>
            <Field label={t('dateTo')} htmlFor="sf-to"><Input id="sf-to" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={isDefault} onCheckedChange={(v) => setIsDefault(v === true)} /> {t('setDefault')}</label>
          <div className="flex justify-end"><Button type="submit" loading={busy} disabled={!name.trim()}>{t('create')}</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
