'use client';
// Phase 7 — D6: owner / editor / viewer roles on a playbook.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import type { PlaybookMemberDTO, PlaybookRole } from '@edura/shared';
import { Badge, Button, Card, Input, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { errText } from '../shared';
import { ShareButtonP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

export function MembersPanel({ playbookId, canManage, meId }: { playbookId: string; canManage: boolean; meId: string | undefined }) {
  const t = useTranslations('playbookP7');
  const qc = useQueryClient();
  const key = ['playbook-members', playbookId] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.get<PlaybookMemberDTO[]>(`/playbooks/${playbookId}/members`) });
  const [emailAddr, setEmail] = useState('');
  const [role, setRole] = useState<PlaybookRole>('editor');
  const after = (rows: PlaybookMemberDTO[]) => {
    qc.setQueryData(key, rows);
    void qc.invalidateQueries({ queryKey: ['playbook', playbookId] });
  };
  const set = useMutation({
    mutationFn: (b: { email?: string; userId?: string; role: PlaybookRole }) => api.put<PlaybookMemberDTO[]>(`/playbooks/${playbookId}/members`, b),
    onSuccess: (rows) => { after(rows); setEmail(''); toast.success(t('members.saved')); },
    onError: (e) => toast.error(errText(e, t('members.failed'))),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.del<PlaybookMemberDTO[]>(`/playbooks/${playbookId}/members/${userId}`),
    onSuccess: after,
    onError: (e) => toast.error(errText(e, t('members.failed'))),
  });

  return (
    <Card className="px-5 py-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="font-display text-lg">{t('members.title')}</h2>
        {/* Phase 8 — P: groups and everyone in the workspace, through the shared picker. */}
        {canManage && <ShareButtonP8 resourceType="playbook" resourceId={playbookId} title="" variant="ghost"
          onChanged={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['playbook', playbookId] }); }} />}
      </div>
      <p className="mb-3 text-xs text-fg-muted">{t('members.hint')}</p>
      <ul className="divide-y divide-border">
        {(q.data ?? []).map((m) => (
          <li key={m.userId} className="flex items-center gap-2 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{m.name} <span className="text-xs text-fg-subtle">{m.email}</span></span>
            {canManage && m.role !== 'owner' ? (
              <Select aria-label={t('members.role')} className="h-8 w-32 text-xs" value={m.role} onChange={(e) => {
                const r = e.target.value as PlaybookRole;
                if (r === 'owner' && !confirm(t('members.confirmTransfer', { name: m.name }))) return;
                set.mutate({ userId: m.userId, role: r });
              }}>
                <option value="editor">{t('roles.editor')}</option>
                <option value="viewer">{t('roles.viewer')}</option>
                <option value="owner">{t('members.makeOwner')}</option>
              </Select>
            ) : <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}>{t(`roles.${m.role}`)}</Badge>}
            {m.role !== 'owner' && (canManage || m.userId === meId) && (
              <Button variant="ghost" size="icon" aria-label={t('members.remove')} onClick={() => remove.mutate(m.userId)}><Trash2 className="h-3.5 w-3.5" /></Button>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (emailAddr.trim()) set.mutate({ email: emailAddr.trim(), role }); }}>
          <Input type="email" aria-label={t('members.email')} placeholder={t('members.email')} value={emailAddr} onChange={(e) => setEmail(e.target.value)} className="min-w-48 flex-1" />
          <Select aria-label={t('members.role')} className="w-32" value={role} onChange={(e) => setRole(e.target.value as PlaybookRole)}>
            <option value="editor">{t('roles.editor')}</option>
            <option value="viewer">{t('roles.viewer')}</option>
          </Select>
          <Button type="submit" variant="secondary" loading={set.isPending} disabled={!emailAddr.trim()}><UserPlus className="h-4 w-4" />{t('members.add')}</Button>
        </form>
      )}
    </Card>
  );
}
