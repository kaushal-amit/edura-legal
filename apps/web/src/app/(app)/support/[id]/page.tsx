'use client';
// Phase 11 — B3: one support request: description, comments, attachments and status actions.
import { use } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { SupportRequestDetailDTO } from '@edura/shared';
import { PageHeader, PageSkeleton } from '@/components/ui';
import { SeverityBadge, StatusLabel, SupportDetailView } from '@/components/p11/SupportRequests';
import { api } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';

export default function SupportRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations('p11.support');
  const me = useMe();
  // Same key and fetcher as the detail view (shared cache: one request).
  const q = useQuery({ queryKey: ['support', 'request', id], queryFn: () => api.get<SupportRequestDetailDTO>(`/support/requests/${id}`) });
  if (me.isLoading) return <PageSkeleton variant="detail" />;
  const operatorView = q.data?.viewerIsOperator && q.data.workspace.id !== me.data?.workspace.id;
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        breadcrumb={[{ label: operatorView ? t('operator.title') : t('title'), href: operatorView ? '/support/operator' : '/support' }, { label: q.data?.reference ?? '…' }]}
        title={q.data?.subject ?? t('detail.loading')}
        meta={q.data ? <><span className="font-mono">{q.data.reference}</span><StatusLabel s={q.data.status} /><SeverityBadge s={q.data.severity} />{operatorView && <span>{q.data.workspace.name}</span>}</> : undefined}
      />
      <div className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-8">
        <SupportDetailView id={id} isAdmin={isAdminRole(me.data?.role)} />
      </div>
    </div>
  );
}
