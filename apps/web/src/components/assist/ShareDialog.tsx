'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Eye } from 'lucide-react';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Button, Dialog, DialogContent, Field, Input } from '@/components/ui';

/** Share a thread (view-only) with a workspace member by email. */
export function ShareDialog({ threadId, title, open, onOpenChange }: { threadId: string; title: string; open: boolean; onOpenChange(open: boolean): void }) {
  const me = useMe();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const sharingEnabled = me.data?.settings.sharingEnabled ?? true;
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const share = useMutation({
    mutationFn: () => api.post(`/threads/${threadId}/share`, { email: email.trim(), permission: 'view' }),
    onSuccess: () => {
      toast.success(`Shared with ${email.trim()}`);
      setEmail('');
      qc.invalidateQueries({ queryKey: ['threads'] });
      qc.invalidateQueries({ queryKey: ['thread', threadId] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Share thread" description={`"${title || 'Untitled thread'}"`} className="w-[min(460px,calc(100vw-32px))]">
        {sharingEnabled ? (
          <form onSubmit={(e) => { e.preventDefault(); if (valid) share.mutate(); }} className="flex flex-col gap-4">
            <Field label="Colleague's email" htmlFor="share-email" hint="They must be a member of this workspace.">
              <Input id="share-email" type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@firm.com" />
            </Field>
            <div className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs leading-relaxed text-fg-muted">
              <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Shared threads are view-only. The recipient can read the conversation and open its sources, but cannot add messages.
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" loading={share.isPending} disabled={!valid}>Share</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-fg-muted">Sharing is turned off for this workspace. An admin can enable it in Settings.</p>
            <div className="flex justify-end"><Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button></div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
