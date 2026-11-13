'use client';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { MessageCircleQuestion, Settings2, SquarePen } from 'lucide-react';
import { Button, EmptyState, ErrorState, Input, PageHeader, Select, Tabs, TabsList, TabsTrigger, buttonVariants } from '@/components/ui';
import { isAdminRole, useMe } from '@/lib/hooks';
import { QueueList } from '@/components/intake/QueueList';
import { StarterPackAction } from '@/components/activation/StarterPacks'; // Phase 13 — A1
const NewRequestDialog = dynamic(() => import('@/components/intake/NewRequestDialog').then((m) => m.NewRequestDialog));
import { useIntakeLiveUpdates, useIntakeMembers, useIntakeRequests, useIntakeTypes } from '@/components/intake/hooks';
import { PRIORITY_LABEL } from '@/components/intake/format';

type View = 'triage' | 'mine' | 'all' | 'resolved';


export default function IntakePage() {
  const t = useTranslations('intake.page');
  const ti = useTranslations('intake');
  const tg = useTranslations();
  const me = useMe();
  const role = me.data?.role;
  const guest = role === 'guest';
  const team = role === 'owner' || role === 'admin' || role === 'member';
  const admin = isAdminRole(role);
  const [view, setView] = useState<View>('triage');
  const [q, setQ] = useState('');
  const [priority, setPriority] = useState('');
  const [typeId, setTypeId] = useState('');
  const [assignee, setAssignee] = useState('');
  const [newOpen, setNewOpen] = useState(false);

  const dq = useDeferredValue(q);
  useIntakeLiveUpdates(!!me.data && !guest);
  const types = useIntakeTypes(!!me.data && !guest);
  const members = useIntakeMembers(team);
  const list = useIntakeRequests({
    view: team ? view : 'all',
    q: dq.trim() || undefined,
    priority: priority || undefined,
    typeId: typeId || undefined,
    assignee: team ? assignee || undefined : undefined,
  });

  if (guest) {
    return (
      <div className="px-4 py-10 sm:px-8">
        <EmptyState title={t('guestTitle')} description={t('guestDesc')} />
      </div>
    );
  }

  const copy = { title: t('viewCopy.' + view + '.title'), description: t('viewCopy.' + view + '.description') };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        eyebrow={tg('shell.groups.practice')}
        title={t('title')}
        subtitle={team ? t('subtitleTeam') : t('subtitleMine')}
        actions={(
          <>
            {team && (
              <Link href="/intake/ask-legal" className={buttonVariants({ variant: 'ghost' })}>
                <MessageCircleQuestion className="h-4 w-4" aria-hidden />{t('askLegalInsights')}
              </Link>
            )}
            {admin && (
              <Link href="/settings?tab=intake" className={buttonVariants({ variant: 'secondary' })}>
                <Settings2 className="h-4 w-4" aria-hidden />{t('portalRouting')}
              </Link>
            )}
            <Button onClick={() => setNewOpen(true)}>
              <SquarePen className="h-4 w-4" aria-hidden />{t('newRequest')}
            </Button>
          </>
        )}
      />

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-6 md:px-8">
        {team && (
          <Tabs value={view} onValueChange={(v) => setView(v as View)}>
            <TabsList aria-label={t('queueViews')} className="max-w-full overflow-x-auto">
              <TabsTrigger value="triage">{t('tabTriage')}</TabsTrigger>
              <TabsTrigger value="mine">{t('tabMine')}</TabsTrigger>
              <TabsTrigger value="all">{t('tabAll')}</TabsTrigger>
              <TabsTrigger value="resolved">{t('tabResolved')}</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t('searchRequests')}
            placeholder={t('searchPlaceholder')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="w-full sm:w-72"
          />
          <Select aria-label={t('filterPriority')} className="min-w-0 flex-1 sm:w-36 sm:flex-none" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="">{t('anyPriority')}</option>
            {(Object.keys(PRIORITY_LABEL) as Array<keyof typeof PRIORITY_LABEL>).map((p) => <option key={p} value={p}>{ti('priority.' + p)}</option>)}
          </Select>
          <Select aria-label={t('filterType')} className="min-w-0 flex-1 sm:w-48 sm:flex-none" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">{t('anyType')}</option>
            {(types.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
          {team && (
            <Select aria-label={t('filterAssignee')} className="min-w-0 flex-1 sm:w-44 sm:flex-none" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">{t('anyone')}</option>
              <option value="me">{t('assignedToMe')}</option>
              <option value="unassigned">{t('unassigned')}</option>
              {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          )}
        </div>

        {list.isError ? (
          <ErrorState title={t('loadFailed')} description={t('loadFailedDesc')} onRetry={() => void list.refetch()} />
        ) : (
          <QueueList
            rows={list.data}
            loading={list.isLoading}
            canManage={team}
            members={members.data ?? []}
            empty={team ? copy : { title: t('emptyMineTitle'), description: t('emptyMineDesc') }}
          />
        )}
        {/* Phase 13 — A1: an empty queue offers the in-house starter pack (owners and admins, until a pack is loaded). */}
        {team && !list.isError && list.data?.length === 0 && (
          <div className="-mt-8 pb-8"><StarterPackAction area="intake" /></div>
        )}
      </div>

      {newOpen && <NewRequestDialog open={newOpen} onOpenChange={setNewOpen} types={types.data ?? []} />}
    </div>
  );
}
