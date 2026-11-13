'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { Badge, Button, EmptyState, PageHeader, Skeleton, StatusDot, buttonVariants } from '@/components/ui';
import { confirmAsync } from '@/components/common/confirm';
import { api, ApiError } from '@/lib/api';
import { intakeRequestQuery } from '@/lib/route-queries';
import { RequestThread } from '@/components/intake/RequestThread';
import { RequestPanel } from '@/components/intake/RequestPanel';
import { AgentDrafts, NeededBy, RequestNotices } from '@/components/intake/IntakeP13'; // Phase 13 — L1
import { PRIORITY_TONE, STATUS_TONE, slaLabel } from '@/components/intake/format';
import { useIntakeLiveUpdates } from '@/components/intake/hooks';
import { useMe } from '@/lib/hooks';

export default function IntakeRequestPage() {
  const t = useTranslations('intake.detail');
  const ti = useTranslations('intake');
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.del(`/intake/requests/${id}`),
    onSuccess: () => { toast.success(t('deleted')); void qc.invalidateQueries({ queryKey: ['intake'] }); router.push('/intake'); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t('deleteFailed')),
  });
  useIntakeLiveUpdates(!!me.data);
  const detail = useQuery({
    ...intakeRequestQuery(id),
    enabled: !!me.data,
    refetchInterval: 30_000,
    retry: false,
  });

  if (detail.isError) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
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
          actions={d.canManage && (d.status === 'resolved' || d.status === 'closed') ? (
            <Button variant="ghost" size="sm" loading={remove.isPending} onClick={() => void confirmAsync(t('confirmDelete', { reference: d.reference })).then((ok) => { if (ok) remove.mutate(); })}>
              {!remove.isPending && <Trash2 className="h-3.5 w-3.5" aria-hidden />}{t('deleteRequest')}
            </Button>
          ) : undefined}
          title={d.title}
          subtitle={`${d.reference}${d.typeName ? ` · ${d.typeName}` : ''}`}
          meta={(
            <>
              <StatusDot tone={STATUS_TONE[d.status]} label={ti('status.' + d.status)} className="text-xs" />
              <Badge variant="dot" tone={PRIORITY_TONE[d.priority]}>{ti('priority.' + d.priority)}</Badge>
              {slaLabel(d.slaDueAt, d.slaBreached) && (
                <span className={d.slaBreached ? 'font-medium text-negative' : undefined}>{slaLabel(d.slaDueAt, d.slaBreached)}</span>
              )}
              <NeededBy neededBy={d.neededBy} conflict={d.neededByConflict} />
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
              <RequestNotices detail={d} />
              <AgentDrafts detail={d} />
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
