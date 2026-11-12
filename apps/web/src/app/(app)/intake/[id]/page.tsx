'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';

import type { IntakeRequestDetailDTO } from '@edura/shared';
import { Badge, EmptyState, PageHeader, Skeleton, StatusDot, buttonVariants } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { RequestThread } from '@/components/intake/RequestThread';
import { RequestPanel } from '@/components/intake/RequestPanel';
import { PRIORITY_TONE, STATUS_TONE, slaLabel } from '@/components/intake/format';
import { useIntakeLiveUpdates } from '@/components/intake/hooks';
import { useMe } from '@/lib/hooks';

export default function IntakeRequestPage() {
  const t = useTranslations('intake.detail');
  const ti = useTranslations('intake');
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  useIntakeLiveUpdates(!!me.data);
  const detail = useQuery<IntakeRequestDetailDTO, ApiError>({
    queryKey: ['intake', 'request', id],
    queryFn: () => api.get<IntakeRequestDetailDTO>(`/intake/requests/${id}`),
    enabled: !!me.data,
    refetchInterval: 30_000,
    retry: false,
  });

  if (detail.isError) {
    const notFound = detail.error.status === 404;
    return (
      <div className="px-4 py-10 sm:px-8">
        <EmptyState
          title={notFound ? t('notFound') : t('loadFailed')}
          description={notFound ? t('notFoundDesc') : t('loadFailedDesc')}
          action={<Link href="/intake" className={buttonVariants({ variant: "secondary" })}>{t("backToIntake")}</Link>}
        />
      </div>
    );
  }

  const d = detail.data;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {d ? (
        <PageHeader
          breadcrumb={[{ label: t('intake'), href: '/intake' }]}
          title={d.title}
          subtitle={`${d.reference}${d.typeName ? ` · ${d.typeName}` : ''}`}
          meta={(
            <>
              <StatusDot tone={STATUS_TONE[d.status]} label={ti('status.' + d.status)} className="text-xs" />
              <Badge variant="dot" tone={PRIORITY_TONE[d.priority]}>{ti('priority.' + d.priority)}</Badge>
              {slaLabel(d.slaDueAt, d.slaBreached) && (
                <span className={d.slaBreached ? 'font-medium text-negative' : undefined}>{slaLabel(d.slaDueAt, d.slaBreached)}</span>
              )}
            </>
          )}
        />
      ) : (
        <div className="px-4 pb-5 pt-8 md:px-8"><Skeleton className="h-8 w-80" /></div>
      )}

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        {d ? (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="min-w-0 space-y-6">
              <div className="rounded-lg border border-border bg-surface p-4 shadow-card">
                <div className="mb-1.5 text-xs text-fg-subtle">{t('requestFrom', { name: d.requesterName })}</div>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{d.description || t('noDescription')}</p>
              </div>
              <RequestThread detail={d} />
            </div>
            <RequestPanel detail={d} />
          </div>
        ) : (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>
            <div className="space-y-3"><Skeleton className="h-64 w-full" /></div>
          </div>
        )}
      </div>
    </div>
  );
}
