'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { toast } from 'sonner';
import type { IntakeMessageDTO, IntakeRequestDetailDTO } from '@edura/shared';
import { Button, Checkbox, Label, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { fmtDateTime } from './format';

export function RequestThread({ detail }: { detail: IntakeRequestDetailDTO }) {
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const closed = detail.status === 'resolved' || detail.status === 'closed';
  const canWrite = !closed;

  const send = async () => {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api.post<IntakeMessageDTO>(`/intake/requests/${detail.id}/messages`, { body: text, internal: detail.canManage ? internal : false });
      setBody('');
      setInternal(false);
      await qc.invalidateQueries({ queryKey: ['intake'] });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'The message could not be sent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="intake-thread-heading" className="flex min-h-0 flex-col">
      <h2 id="intake-thread-heading" className="mb-3 text-sm font-medium text-fg-muted">Conversation</h2>
      <ol className="space-y-3" aria-live="polite">
        {detail.messages.length === 0 && (
          <li className="rounded-lg border border-dashed border-border p-4 text-sm text-fg-muted">No messages yet.</li>
        )}
        {detail.messages.map((m) => <Bubble key={m.id} m={m} requesterName={detail.requesterName} />)}
      </ol>

      <div className="mt-4 rounded-lg border border-border bg-surface p-3">
        {canWrite ? (
          <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <Label htmlFor="intake-message" className="sr-only">Message</Label>
            <Textarea
              id="intake-message"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={3}
              maxLength={10000}
              placeholder={detail.canManage ? 'Write a reply to the requester, or an internal note' : 'Write a reply to Legal'}
              onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send(); }}
              className="border-0 bg-transparent px-0 focus:ring-0"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              {detail.canManage ? (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
                  <Checkbox checked={internal} onCheckedChange={(v) => setInternal(v === true)} aria-label="Internal note" />
                  <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" aria-hidden />Internal note (team only)</span>
                </label>
              ) : <span className="text-xs text-fg-subtle">Ctrl or Cmd + Enter to send</span>}
              <Button type="submit" size="sm" loading={busy} disabled={!body.trim()}>{internal ? 'Add note' : 'Send'}</Button>
            </div>
          </form>
        ) : (
          <p className="text-sm text-fg-muted">This request is {detail.status === 'closed' ? 'closed' : 'resolved'}. Ask Legal to reopen it if you need more.</p>
        )}
      </div>
    </section>
  );
}

function Bubble({ m, requesterName }: { m: IntakeMessageDTO; requesterName: string }) {
  const who = m.fromAgent ? 'Intake assistant' : m.fromRequester ? requesterName : m.authorName || 'Legal team';
  return (
    <li className={cn(
      'rounded-lg border p-3.5',
      m.internal && 'border-dashed border-caution/60 bg-caution-soft/40',
      !m.internal && m.fromAgent && 'border-border bg-accent-soft/50',
      !m.internal && !m.fromAgent && m.fromRequester && 'border-border bg-surface-2',
      !m.internal && !m.fromAgent && !m.fromRequester && 'border-border bg-surface',
    )}>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
        <span className="font-medium text-fg">{who}</span>
        {m.fromRequester && <span>requester</span>}
        {m.internal && <span className="inline-flex items-center gap-1 font-medium text-caution"><Lock className="h-3 w-3" aria-hidden />Internal note, not visible to the requester</span>}
        <span className="ml-auto whitespace-nowrap">{fmtDateTime(m.createdAt)}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.body}</p>
    </li>
  );
}
