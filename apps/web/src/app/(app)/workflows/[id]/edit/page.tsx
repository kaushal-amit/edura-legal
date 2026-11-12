'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { WorkflowDTO } from '@edura/shared';
import { Button, EmptyState } from '@/components/ui';
import { api } from '@/lib/api';
import { BuilderSkeleton, WorkflowBuilder } from '@/components/workflows/WorkflowBuilder';
import { errMsg } from '@/components/vault/shared';

export default function EditWorkflowPage() {
  const t = useTranslations('workflowsL.edit');
  const { id } = useParams<{ id: string }>();
  // staleTime 0: always edit the latest saved version.
  const wf = useQuery({ queryKey: ['workflow', id], queryFn: () => api.get<WorkflowDTO>('/workflows/' + id), staleTime: 0 });

  if (wf.isLoading) return <BuilderSkeleton />;
  if (wf.isError || !wf.data) {
    return (
      <div className="px-8 py-10">
        <EmptyState title={t('unavailable')} description={errMsg(wf.error, t('loadFailed'))} action={<Link href="/workflows"><Button variant="secondary">{t('backToWorkflows')}</Button></Link>} />
      </div>
    );
  }
  if (wf.data.system) {
    return (
      <div className="px-8 py-10">
        <EmptyState
          title={t('readOnlyTitle')}
          description={t('readOnlyDesc')}
          action={<Link href={'/workflows/new?from=' + id}><Button>{t('duplicate')}</Button></Link>}
        />
      </div>
    );
  }
  return <WorkflowBuilder key={wf.data.id + ':' + wf.data.version} workflow={wf.data} />;
}
