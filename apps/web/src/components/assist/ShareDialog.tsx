'use client';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { ShareDialogP8 } from '@/components/sharing-p8/SharePanel';

/** Share a thread with a person, a group or everyone in the workspace (Phase 8 — P: the shared picker). */
export function ShareDialog({ threadId, title, open, onOpenChange }: { threadId: string; title: string; open: boolean; onOpenChange(open: boolean): void }) {
  const t = useTranslations('assist');
  const qc = useQueryClient();
  return (
    <ShareDialogP8
      resourceType="thread" resourceId={threadId} title={title || t('untitledThread')} open={open} onOpenChange={onOpenChange}
      onChanged={() => {
        qc.invalidateQueries({ queryKey: ['threads'] });
        qc.invalidateQueries({ queryKey: ['thread', threadId] });
      }}
    />
  );
}
