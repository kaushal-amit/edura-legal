'use client';
// Phase 14 — M: client-email mode. Turns an answer, draft, agent output, document or memo into a plain-language email
// for the client: no internal reasoning, citations become document references, greeting from the matter's client, the
// saved sign-off. Copy it, open it in the mail app, or send it to the paired Outlook add-in.
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Mail, Send } from 'lucide-react';
import type { ClientEmailDTO, ContentRef } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Notice, Skeleton, Textarea } from '@/components/ui';

export function ClientEmailDialog({ source, matterId, open, onOpenChange }: {
  source: ContentRef | null; matterId?: string | null; open: boolean; onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations('draftsP14.email');
  const [recipient, setRecipient] = useState('');
  const [email, setEmail] = useState<ClientEmailDTO | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const gen = useMutation({
    mutationFn: (sendToOutlook: boolean) => api.post<ClientEmailDTO>('/client-email', {
      source, matterId: matterId ?? null, recipientName: recipient.trim() || undefined, sendToOutlook,
    }),
    onSuccess: (e) => { setEmail(e); setSubject(e.subject); setBody(e.body); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const queue = useMutation({
    mutationFn: () => api.post(`/client-email/${email!.id}/outlook`, { subject, body, to: email!.to }),
    onSuccess: () => toast.success(t('queued')),
    onError: (e) => toast.error(errorMessage(e)),
  });
  // A new source starts over; the first draft is generated when the dialog opens. Keyed by value, not identity.
  const sourceKey = source ? JSON.stringify(source) : '';
  useEffect(() => {
    if (!open) return;
    setEmail(null); setSubject(''); setBody('');
    if (source) gen.mutate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceKey]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(`${subject}\n\n${body}`); toast.success(t('copied')); } catch { toast.error(t('copyFailed')); }
  };
  const mailto = `mailto:${encodeURIComponent(email?.to ?? '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.slice(0, 1800))}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(720px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field label={t('recipient')} hint={t('recipientHint')} htmlFor="ce-recipient" className="flex-1">
              <Input id="ce-recipient" value={recipient} maxLength={200} onChange={(e) => setRecipient(e.target.value)} />
            </Field>
            <Button variant="secondary" loading={gen.isPending} onClick={() => gen.mutate(false)} disabled={!source}>{t('regenerate')}</Button>
          </div>
          {gen.isPending && !email ? <Skeleton className="h-64" /> : email ? (
            <>
              <Field label={t('subject')} htmlFor="ce-subject"><Input id="ce-subject" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
              <Field label={t('body')} htmlFor="ce-body"><Textarea id="ce-body" rows={14} value={body} onChange={(e) => setBody(e.target.value)} className="font-[inherit]" /></Field>
              {email.references.length > 0 && <p className="text-xs text-fg-muted">{t('references', { list: email.references.map((r) => r.label).join('; ') })}</p>}
              <Notice tone="info">{t('reviewNotice')}</Notice>
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={!email} onClick={() => { void copy(); }}><Copy className="h-4 w-4" />{t('copy')}</Button>
          <a href={email ? mailto : undefined} aria-disabled={!email} className={email ? 'inline-flex' : 'pointer-events-none inline-flex opacity-50'}>
            <Button variant="ghost" tabIndex={-1} disabled={!email}><Mail className="h-4 w-4" />{t('openMail')}</Button>
          </a>
          {email?.outlookPaired && (
            <Button loading={queue.isPending} disabled={!body.trim()} onClick={() => queue.mutate()}><Send className="h-4 w-4" />{t('sendOutlook')}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
