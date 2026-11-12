'use client';
import { useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { WorkflowDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { BuilderSkeleton, WorkflowBuilder } from '@/components/workflows/WorkflowBuilder';
import { ErrorNote } from '@/components/vault/shared';

export default function NewWorkflowPage() {
  return (
    <Suspense fallback={<BuilderSkeleton />}>
      <NewWorkflow />
    </Suspense>
  );
}

function NewWorkflow() {
  const t = useTranslations('workflowsL.new');
  // `?from=<id>` duplicates an existing (e.g. built-in) workflow into a new editable one.
  const from = useSearchParams().get('from');
  const source = useQuery({ queryKey: ['workflow', from], queryFn: () => api.get<WorkflowDTO>('/workflows/' + from), enabled: !!from });

  if (!from) return <WorkflowBuilder />;
  if (source.isLoading) return <BuilderSkeleton />;
  if (source.isError || !source.data) {
    return <div className="px-8 py-8"><ErrorNote error={source.error ?? new Error(t('notFound'))} onRetry={() => source.refetch()} /></div>;
  }
  const w = source.data;
  return (
    <WorkflowBuilder
      key={w.id}
      seed={{ name: t('copyName', { name: w.name }).slice(0, 200), description: w.description, category: w.category, definition: w.definition }}
    />
  );
}
