'use client';
// Phase 7 — D5: playbook builder conversations (list + start a new one).
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ChevronLeft, MessagesSquare, Plus } from 'lucide-react';
import { toast } from 'sonner';
import type { BuilderSessionDTO, BuilderSessionSummaryDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { errText } from '@/components/contracts/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function PlaybookBuilderListPage() {
  const t = useTranslations('playbookP7');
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
        title={t('builder.title')} subtitle={t('builder.subtitle')}
        actions={canCreate ? <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" />{t('builder.new')}</Button> : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
        <Link href="/contracts/playbooks" className="mb-4 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />{t('common.playbooks')}</Link>
        {list.isLoading ? <Skeleton className="h-40 w-full" />
          : !list.data?.length ? (
            <EmptyState icon={<MessagesSquare className="h-8 w-8" />} title={t('builder.emptyTitle')} description={t('builder.emptyText')}
              action={canCreate ? <Button onClick={() => create.mutate()} loading={create.isPending}><Plus className="h-4 w-4" />{t('builder.new')}</Button> : undefined} />
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.data.map((s) => (
                <Link key={s.id} href={`/contracts/playbooks/builder/${s.id}`} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <Card className="h-full px-4 py-3 transition-colors hover:border-border-strong">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-display text-[17px] leading-snug">{s.name}</div>
                      <Badge tone={s.status === 'saved' ? 'positive' : 'neutral'}>{t(`builder.status.${s.status}`)}</Badge>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-fg-muted">
                      <Badge>{t('builder.ruleCount', { n: s.ruleCount })}</Badge>
                      <Badge>{t('builder.sourceCount', { n: s.sourceCount })}</Badge>
                      <span>{new Date(s.updatedAt).toLocaleString()}</span>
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
