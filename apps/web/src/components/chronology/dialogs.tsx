'use client';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  CHRONOLOGY_SIGNIFICANCE, type ChronologyFactDTO, type ChronologySignificance, type ChronologySourceDTO,
} from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';

import { errText, SIGNIFICANCE_META } from './shared';
import { ShareDialogP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

/** Add a fact by hand, optionally with an exact passage from one of the sources. */
export function AddFactDialog({ chronologyId, open, onOpenChange, onCreated }: {
  chronologyId: string; open: boolean; onOpenChange: (v: boolean) => void; onCreated: (f: ChronologyFactDTO) => void;
}) {
  const t = useTranslations('chronologies.dialogs');
  const tc = useTranslations('common');
  const ts = useTranslations('chronologies.shared');
  const [description, setDescription] = useState('');
  const [dateIso, setDateIso] = useState('');
  const [dateText, setDateText] = useState('');
  const [significance, setSignificance] = useState<ChronologySignificance>('relevant');
  const [sourceFileId, setSourceFileId] = useState('');
  const [quote, setQuote] = useState('');
  const sources = useQuery({
    queryKey: ['chronology-sources', chronologyId],
    queryFn: () => api.get<ChronologySourceDTO[]>(`/chronologies/${chronologyId}/sources`),
    enabled: open,
  });
  const dateOk = !dateIso || /^\d{4}(-\d{2}(-\d{2})?)?$/.test(dateIso);
  const reset = () => { setDescription(''); setDateIso(''); setDateText(''); setSignificance('relevant'); setSourceFileId(''); setQuote(''); };
  const create = useMutation({
    mutationFn: () => api.post<ChronologyFactDTO>(`/chronologies/${chronologyId}/facts`, {
      description: description.trim(), dateIso: dateIso || null, ...(dateText.trim() ? { dateText: dateText.trim() } : {}), significance,
      ...(sourceFileId ? { sourceFileId } : {}), ...(sourceFileId && quote.trim() ? { quote: quote.trim() } : {}),
    }),
    onSuccess: (f) => { onCreated(f); toast.success(t('added')); onOpenChange(false); reset(); },
    onError: (e) => toast.error(errText(e, t('addError'))),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title={t('title')} description={t('description')}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (description.trim() && dateOk) create.mutate(); }}>
          <Field label={t('fact')} htmlFor="nf-desc"><Textarea id="nf-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} required /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('dateLabel')} htmlFor="nf-date" hint={dateOk ? t('dateHint') : <span className="text-negative">{t('dateInvalid')}</span>}>
              <Input id="nf-date" value={dateIso} onChange={(e) => setDateIso(e.target.value.trim())} placeholder="2024-03-12" />
            </Field>
            <Field label={t('dateAsStated')} htmlFor="nf-dtext"><Input id="nf-dtext" value={dateText} onChange={(e) => setDateText(e.target.value)} maxLength={200} placeholder={t('dateAsStatedPlaceholder')} /></Field>
          </div>
          <Field label={t('significance')} htmlFor="nf-sig">
            <Select id="nf-sig" value={significance} onChange={(e) => setSignificance(e.target.value as ChronologySignificance)}>
              {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{ts(`significance.${SIGNIFICANCE_META[s].key}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('source')} htmlFor="nf-src">
            <Select id="nf-src" value={sourceFileId} onChange={(e) => setSourceFileId(e.target.value)}>
              <option value="">{t('noSource')}</option>
              {(sources.data ?? []).map((s) => <option key={s.fileId} value={s.fileId}>{s.name}</option>)}
            </Select>
          </Field>
          {sourceFileId && (
            <Field label={t('exactPassage')} htmlFor="nf-quote" hint={t('exactPassageHint')}>
              <Textarea id="nf-quote" value={quote} onChange={(e) => setQuote(e.target.value)} rows={2} maxLength={4000} />
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending} disabled={!description.trim() || !dateOk}>{t('addFact')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Share a chronology with a person, a group or everyone in the workspace (Phase 8 — P: the shared picker). */
export function ShareChronologyDialog({ chronologyId, open, onOpenChange }: { chronologyId: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  return <ShareDialogP8 resourceType="chronology" resourceId={chronologyId} title="" open={open} onOpenChange={onOpenChange} />;
}
