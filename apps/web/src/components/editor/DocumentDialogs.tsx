'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import type { DocumentDetailDTO, SharePermission } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjects } from '@/lib/hooks';

const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function ShareDocumentDialog({ doc, open, onOpenChange }: { doc: DocumentDetailDTO; open: boolean; onOpenChange(v: boolean): void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [permission, setPermission] = useState<SharePermission>('edit');
  const refresh = () => qc.invalidateQueries({ queryKey: ['document', doc.id] });
  const share = useMutation({
    mutationFn: () => api.post(`/documents/${doc.id}/share`, { email: email.trim(), permission }),
    onSuccess: () => { setEmail(''); void refresh(); toast.success('Shared'); },
    onError: (e) => toast.error(err(e, 'Could not share the document')),
  });
  const revoke = useMutation({
    mutationFn: (userId: string) => api.del(`/documents/${doc.id}/shares/${userId}`),
    onSuccess: () => { void refresh(); toast.success('Access removed'); },
    onError: (e) => toast.error(err(e, 'Could not remove access')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Share document" description="People with access to the linked matter or Vault project can also open it." className="w-[min(520px,calc(100vw-32px))]">
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (email.trim()) share.mutate(); }}>
          <Field label="Workspace member email" htmlFor="doc-share-email" className="flex-1">
            <Input id="doc-share-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@firm.com" required />
          </Field>
          <Select value={permission} onChange={(e) => setPermission(e.target.value as SharePermission)} aria-label="Permission" className="w-28">
            <option value="edit">Can edit</option>
            <option value="view">Can view</option>
          </Select>
          <Button type="submit" loading={share.isPending} disabled={!email.trim()}>Share</Button>
        </form>
        <ul className="mt-4 divide-y divide-border text-sm">
          {doc.shares.map((s) => (
            <li key={s.userId} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0"><div className="truncate font-medium">{s.name}</div><div className="truncate text-xs text-fg-muted">{s.email}</div></div>
              <span className="text-xs text-fg-muted">{s.permission === 'edit' ? 'Can edit' : 'Can view'}</span>
              <Button size="icon" variant="ghost" aria-label={`Remove ${s.name}`} onClick={() => revoke.mutate(s.userId)}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
          {!doc.shares.length && <li className="py-2 text-xs text-fg-muted">Not shared with anyone individually yet.</li>}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

interface MatterOption { id: string; name: string; clientName?: string }

/** Link the document to a matter and / or Vault project (owner only). */
export function LinkDocumentDialog({ doc, open, onOpenChange }: { doc: DocumentDetailDTO; open: boolean; onOpenChange(v: boolean): void }) {
  const qc = useQueryClient();
  const [matterId, setMatterId] = useState(doc.matterId ?? '');
  const [projectId, setProjectId] = useState(doc.projectId ?? '');
  useEffect(() => { if (open) { setMatterId(doc.matterId ?? ''); setProjectId(doc.projectId ?? ''); } }, [open, doc.matterId, doc.projectId]);
  const projects = useProjects(open);
  const matters = useQuery({ queryKey: ['matters', 'for-documents'], queryFn: () => api.get<MatterOption[]>('/matters'), enabled: open, retry: false });
  const save = useMutation({
    mutationFn: () => api.patch(`/documents/${doc.id}`, { matterId: matterId || null, projectId: projectId || null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['document', doc.id] }); void qc.invalidateQueries({ queryKey: ['documents'] }); onOpenChange(false); toast.success('Links updated'); },
    onError: (e) => toast.error(err(e, 'Could not update the links')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Matter and project" description="Members of the linked matter or project inherit access, and ethical walls on them apply to this document." className="w-[min(520px,calc(100vw-32px))]">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label="Matter" htmlFor="doc-link-matter">
            <Select id="doc-link-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)}>
              <option value="">None</option>
              {(Array.isArray(matters.data) ? matters.data : []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
            </Select>
          </Field>
          <Field label="Vault project" htmlFor="doc-link-project" hint="Also the default source for cited drafts.">
            <Select id="doc-link-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">None</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
