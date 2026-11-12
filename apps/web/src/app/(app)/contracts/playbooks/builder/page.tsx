'use client';
// Phase 7 — D5: playbook builder conversations (list + start a new one).
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { MessagesSquare, Plus } from 'lucide-react';
import { toast } from 'sonner';
import type { BuilderSessionDTO, BuilderSessionSummaryDTO } from '@edura/shared';
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, StatusDot } from '@/components/ui';
import { errText } from '@/components/contracts/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function PlaybookBuilderListPage() {
  const t = useTranslations('playbookP7');
  const tr = useTranslations();
  const router = useRouter();
  const me = useMe();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const list = useQuery({ queryKey: ['playbook-builder'], queryFn: () => api.get<BuilderSessionSummaryDTO[]>('/playbook-builder/sessions') });
  const create = useMutation({
    mutationFn: () => api.post<BuilderSessionDTO>('/playbook-builder/sessions', {}),
    onSuccess: (s) => router.push(`/contracts/playbooks/builder/${s.id}`),
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: tr('contracts.title'), href: '/contracts' }, { label: t('common.playbooks'), href: '/contracts/playbooks' }, { label: t('builder.title') }]}
        title={t('builder.title')} subtitle={t('builder.subtitle')}
        actions={canCreate && !!list.data?.length ? <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" />{t('builder.new')}</Button> : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {list.isLoading ? <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-lg" />)}</div>
          : list.isError ? <ErrorState description={errText(list.error)} onRetry={() => void list.refetch()} />
          : !list.data?.length ? (
            <EmptyState icon={<MessagesSquare />} title={t('builder.emptyTitle')} description={t('builder.emptyText')}
              action={canCreate ? <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" />{t('builder.new')}</Button> : undefined} />
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.data.map((s) => (
                <Link key={s.id} href={`/contracts/playbooks/builder/${s.id}`} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <Card interactive className="flex h-full flex-col p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 font-display text-xl text-fg">{s.name}</div>
                      <StatusDot tone={s.status === 'saved' ? 'positive' : 'neutral'} label={t(`builder.status.${s.status}`)} className="mt-1 shrink-0 text-xs" />
                    </div>
                    <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-4 text-xs text-fg-subtle">
                      <span>{t('builder.ruleCount', { n: s.ruleCount })}</span>
                      <span aria-hidden>·</span>
                      <span>{t('builder.sourceCount', { n: s.sourceCount })}</span>
                      <span className="ml-auto tabular-nums">{new Date(s.updatedAt).toLocaleString()}</span>
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
          )}
      </div>
    </div>
  );
}
