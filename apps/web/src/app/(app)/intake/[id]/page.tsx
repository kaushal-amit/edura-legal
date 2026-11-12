'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import type { IntakeRequestDetailDTO } from '@edura/shared';
import { Badge, EmptyState, PageHeader, Skeleton } from '@/components/ui';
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
      <div className="px-8 py-10">
        <EmptyState
          title={notFound ? t('notFound') : t('loadFailed')}
          description={notFound ? t('notFoundDesc') : t('loadFailedDesc')}
          action={<Link href="/intake" className="text-sm underline-offset-2 hover:underline">{t('backToIntake')}</Link>}
        />
      </div>
    );
  }

  const d = detail.data;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="border-b border-border px-4 pt-5 md:px-8">
        <Link href="/intake" className="mb-3 inline-flex items-center gap-1.5 rounded text-xs text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />{t('intake')}
        </Link>
        {d ? (
          <PageHeader
            title={d.title}
            subtitle={`${d.reference}${d.typeName ? ` · ${d.typeName}` : ''}`}
            actions={(
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS_TONE[d.status]}>{ti('status.' + d.status)}</Badge>
                <Badge tone={PRIORITY_TONE[d.priority]}>{ti('priority.' + d.priority)}</Badge>
                {slaLabel(d.slaDueAt, d.slaBreached) && (
                  <span className={d.slaBreached ? 'text-xs font-medium text-negative' : 'text-xs text-fg-muted'}>{slaLabel(d.slaDueAt, d.slaBreached)}</span>
                )}
              </div>
            )}
          />
        ) : (
          <div className="pb-5"><Skeleton className="h-8 w-80" /></div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        {d ? (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="min-w-0 space-y-6">
              <div className="rounded-lg border border-border bg-surface p-4">
                <div className="mb-1 text-xs font-medium text-fg-muted">{t('requestFrom', { name: d.requesterName })}</div>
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
