'use client';
import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CHRONOLOGY_SIGNIFICANCE, type ChronologyFactDTO, type ChronologySignificance, type ChronologySourceDTO,
} from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { errText, SIGNIFICANCE_META } from './shared';

/** Add a fact by hand, optionally with an exact passage from one of the sources. */
export function AddFactDialog({ chronologyId, open, onOpenChange, onCreated }: {
  chronologyId: string; open: boolean; onOpenChange: (v: boolean) => void; onCreated: (f: ChronologyFactDTO) => void;
}) {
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
    onSuccess: (f) => { onCreated(f); toast.success('Fact added'); onOpenChange(false); reset(); },
    onError: (e) => toast.error(errText(e, 'Could not add the fact')),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title="Add a fact" description="Manual facts are accepted. Paste an exact passage from a source to link it.">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (description.trim() && dateOk) create.mutate(); }}>
          <Field label="Fact" htmlFor="nf-desc"><Textarea id="nf-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={4000} required /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date (YYYY-MM-DD, YYYY-MM or YYYY)" htmlFor="nf-date" hint={dateOk ? 'Leave empty if undated.' : <span className="text-negative">Use YYYY-MM-DD, YYYY-MM or YYYY</span>}>
              <Input id="nf-date" value={dateIso} onChange={(e) => setDateIso(e.target.value.trim())} placeholder="2024-03-12" />
            </Field>
            <Field label="Date as stated (optional)" htmlFor="nf-dtext"><Input id="nf-dtext" value={dateText} onChange={(e) => setDateText(e.target.value)} maxLength={200} placeholder="early March 2024" /></Field>
          </div>
          <Field label="Significance" htmlFor="nf-sig">
            <Select id="nf-sig" value={significance} onChange={(e) => setSignificance(e.target.value as ChronologySignificance)}>
              {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{SIGNIFICANCE_META[s].label}</option>)}
            </Select>
          </Field>
          <Field label="Source (optional)" htmlFor="nf-src">
            <Select id="nf-src" value={sourceFileId} onChange={(e) => setSourceFileId(e.target.value)}>
              <option value="">No source</option>
              {(sources.data ?? []).map((s) => <option key={s.fileId} value={s.fileId}>{s.name}</option>)}
            </Select>
          </Field>
          {sourceFileId && (
            <Field label="Exact passage (optional)" htmlFor="nf-quote" hint="Copied from the document; it is checked against the file text.">
              <Textarea id="nf-quote" value={quote} onChange={(e) => setQuote(e.target.value)} rows={2} maxLength={4000} />
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!description.trim() || !dateOk}>Add fact</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Share a chronology with a workspace member (view or edit). */
export function ShareChronologyDialog({ chronologyId, open, onOpenChange }: { chronologyId: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const me = useMe();
  const [email, setEmail] = useState('');
  const [permission, setPermission] = useState<'view' | 'edit'>('view');
  const sharingEnabled = me.data?.settings.sharingEnabled ?? true;
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const share = useMutation({
    mutationFn: () => api.post(`/chronologies/${chronologyId}/share`, { email: email.trim(), permission }),
    onSuccess: () => { toast.success(`Shared with ${email.trim()}`); setEmail(''); onOpenChange(false); },
    onError: (e) => toast.error(errText(e, 'Could not share')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Share chronology" description="People you share with can read the facts and the source passages they cite.">
        {!sharingEnabled ? <p className="text-sm text-fg-muted">Sharing is disabled for this workspace.</p> : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid) share.mutate(); }}>
            <Field label="Workspace member email" htmlFor="sh-email"><Input id="sh-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
            <Field label="Permission" htmlFor="sh-perm">
              <Select id="sh-perm" value={permission} onChange={(e) => setPermission(e.target.value as 'view' | 'edit')}>
                <option value="view">Can view</option><option value="edit">Can edit</option>
              </Select>
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={!valid} loading={share.isPending}>Share</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
