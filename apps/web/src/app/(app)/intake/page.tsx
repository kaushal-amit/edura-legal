'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { Inbox, Settings2, SquarePen } from 'lucide-react';
import { Button, EmptyState, Input, PageHeader, Select, Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { isAdminRole, useMe } from '@/lib/hooks';
import { QueueList } from '@/components/intake/QueueList';
import { NewRequestDialog } from '@/components/intake/NewRequestDialog';
import { useIntakeLiveUpdates, useIntakeMembers, useIntakeRequests, useIntakeTypes } from '@/components/intake/hooks';
import { PRIORITY_LABEL } from '@/components/intake/format';

type View = 'triage' | 'mine' | 'all' | 'resolved';


export default function IntakePage() {
  const t = useTranslations('intake.page');
  const ti = useTranslations('intake');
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

  useIntakeLiveUpdates(!!me.data && !guest);
  const types = useIntakeTypes(!!me.data && !guest);
  const members = useIntakeMembers(team);
  const list = useIntakeRequests({
    view: team ? view : 'all',
    q: q.trim() || undefined,
    priority: priority || undefined,
    typeId: typeId || undefined,
    assignee: team ? assignee || undefined : undefined,
  });

  if (guest) {
    return (
      <div className="px-8 py-10">
        <EmptyState title={t('guestTitle')} description={t('guestDesc')} />
      </div>
    );
  }

  const copy = { title: t('viewCopy.' + view + '.title'), description: t('viewCopy.' + view + '.description') };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={team ? t('subtitleTeam') : t('subtitleMine')}
        actions={(
          <>
            {admin && (
              <Link href="/settings?tab=intake" className="inline-flex h-9 items-center gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3.5 text-sm font-medium text-fg hover:bg-surface-3">
                <Settings2 className="h-4 w-4" aria-hidden />{t('portalRouting')}
              </Link>
            )}
            <Button onClick={() => setNewOpen(true)}>
              <SquarePen className="h-4 w-4" aria-hidden />{t('newRequest')}
            </Button>
          </>
        )}
      />

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-5 md:px-8">
        {team && (
          <Tabs value={view} onValueChange={(v) => setView(v as View)}>
            <TabsList aria-label={t('queueViews')}>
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
          <Select aria-label={t('filterPriority')} className="w-36" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="">{t('anyPriority')}</option>
            {(Object.keys(PRIORITY_LABEL) as Array<keyof typeof PRIORITY_LABEL>).map((p) => <option key={p} value={p}>{ti('priority.' + p)}</option>)}
          </Select>
          <Select aria-label={t('filterType')} className="w-48" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">{t('anyType')}</option>
            {(types.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
          {team && (
            <Select aria-label={t('filterAssignee')} className="w-44" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">{t('anyone')}</option>
              <option value="me">{t('assignedToMe')}</option>
              <option value="unassigned">{t('unassigned')}</option>
              {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          )}
        </div>

        {list.isError ? (
          <EmptyState icon={<Inbox className="h-6 w-6" />} title={t('loadFailed')} description={t('loadFailedDesc')} action={<Button variant="secondary" onClick={() => void list.refetch()}>{t('tryAgain')}</Button>} />
        ) : (
          <QueueList
            rows={list.data}
            loading={list.isLoading}
            canManage={team}
            members={members.data ?? []}
            empty={team ? copy : { title: t('emptyMineTitle'), description: t('emptyMineDesc') }}
          />
        )}
      </div>

      <NewRequestDialog open={newOpen} onOpenChange={setNewOpen} types={types.data ?? []} />
    </div>
  );
}
