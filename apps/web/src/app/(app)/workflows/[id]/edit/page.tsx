'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { WorkflowDTO } from '@edura/shared';
import { Button, EmptyState } from '@/components/ui';
import { api } from '@/lib/api';
import { BuilderSkeleton, WorkflowBuilder } from '@/components/workflows/WorkflowBuilder';
import { errMsg } from '@/components/vault/shared';

export default function EditWorkflowPage() {
  const { id } = useParams<{ id: string }>();
  // staleTime 0: always edit the latest saved version.
  const wf = useQuery({ queryKey: ['workflow', id], queryFn: () => api.get<WorkflowDTO>('/workflows/' + id), staleTime: 0 });

  if (wf.isLoading) return <BuilderSkeleton />;
  if (wf.isError || !wf.data) {
    return (
      <div className="px-8 py-10">
        <EmptyState title="Workflow unavailable" description={errMsg(wf.error, 'This workflow could not be loaded.')} action={<Link href="/workflows"><Button variant="secondary">Back to workflows</Button></Link>} />
      </div>
    );
  }
  if (wf.data.system) {
    return (
      <div className="px-8 py-10">
        <EmptyState
          title="Built-in workflows are read-only"
          description="Duplicate this workflow to create an editable copy for your workspace."
          action={<Link href={'/workflows/new?from=' + id}><Button>Duplicate and customise</Button></Link>}
        />
      </div>
    );
  }
  return <WorkflowBuilder key={wf.data.id + ':' + wf.data.version} workflow={wf.data} />;
}
