'use client';
import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { toast } from 'sonner';
import type { ContractDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from './shared';

/** Upload the counterparty's markup as version n+1; the review re-runs on it. */
export function NewVersionDialog({ contract, open, onOpenChange, onUploaded }: {
  contract: ContractDetailDTO; open: boolean; onOpenChange: (v: boolean) => void; onUploaded: (c: ContractDetailDTO) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => api.upload<ContractDetailDTO>(`/contracts/${contract.id}/versions`, [file!], { note }),
    onSuccess: (c) => {
      toast.success(`Version ${c.versionNumber} uploaded${c.status === 'reviewing' ? '; re-running the review' : ''}`);
      onUploaded(c); onOpenChange(false); setFile(null); setNote('');
    },
    onError: (e) => toast.error(errText(e, 'Upload failed')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Upload version ${contract.versionNumber + 1}`} description="For example the counterparty's markup. The playbook review re-runs and the History tab compares positions across versions.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (file) m.mutate(); }}>
          <div>
            <Button type="button" variant="secondary" onClick={() => ref.current?.click()}><FileUp className="h-4 w-4" />{file ? 'Change file' : 'Choose file'}</Button>
            {file && <span className="ml-3 text-sm">{file.name}</span>}
            <input ref={ref} type="file" className="hidden" accept=".pdf,.docx,.doc,.txt,.md,.rtf,.html" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
          </div>
          <Field label="Note (optional)" htmlFor="vnote">
            <Input id="vnote" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Counterparty markup of 12 March" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!file} loading={m.isPending}>Upload and review</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
