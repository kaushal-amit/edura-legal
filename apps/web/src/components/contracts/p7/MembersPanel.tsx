'use client';
// Phase 7 — D6: owner / editor / viewer roles on a playbook.
import { confirmAsync } from '@/components/common/confirm';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import type { PlaybookMemberDTO, PlaybookRole } from '@edura/shared';
import { Avatar, Button, Card, CardHeader, Input, Select, SkeletonRows } from '@/components/ui';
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
    <Card>
      <CardHeader
        title={t('members.title')}
        description={t('members.hint')}
        actions={canManage ? (
          // Phase 8 — P: groups and everyone in the workspace, through the shared picker.
          <ShareButtonP8 resourceType="playbook" resourceId={playbookId} title="" variant="secondary"
            onChanged={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['playbook', playbookId] }); }} />
        ) : undefined}
      />
      <ul className="divide-y divide-border px-4">
        {q.isLoading && <li className="py-3"><SkeletonRows rows={2} /></li>}
        {(q.data ?? []).map((m) => (
          <li key={m.userId} className="flex min-h-12 items-center gap-3 py-2 text-ui">
            <Avatar name={m.name} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-fg">{m.name}</span>
              <span className="block truncate text-xs text-fg-subtle">{m.email}</span>
            </span>
            {canManage && m.role !== 'owner' ? (
              <Select aria-label={t('members.role')} className="w-32" value={m.role} onChange={(e) => {
                const r = e.target.value as PlaybookRole;
                if (r === 'owner') { void confirmAsync(t('members.confirmTransfer', { name: m.name })).then((ok) => { if (ok) set.mutate({ userId: m.userId, role: r }); }); return; }
                set.mutate({ userId: m.userId, role: r });
              }}>
                <option value="editor">{t('roles.editor')}</option>
                <option value="viewer">{t('roles.viewer')}</option>
                <option value="owner">{t('members.makeOwner')}</option>
              </Select>
            ) : <span className="text-xs text-fg-muted">{t(`roles.${m.role}`)}</span>}
            {m.role !== 'owner' && (canManage || m.userId === meId) && (
              <Button variant="ghost" size="icon-sm" aria-label={t('members.remove')} onClick={() => remove.mutate(m.userId)}><Trash2 className="h-3.5 w-3.5" /></Button>
            )}
          </li>
        ))}
      </ul>
      {canManage && (
        <form method="post" className="flex flex-wrap gap-2 rounded-b-lg border-t border-border bg-surface-raised px-4 py-3" onSubmit={(e) => { e.preventDefault(); if (emailAddr.trim()) set.mutate({ email: emailAddr.trim(), role }); }}>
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
