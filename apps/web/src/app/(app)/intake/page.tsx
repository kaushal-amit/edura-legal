'use client';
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

const VIEW_COPY: Record<View, { title: string; description: string }> = {
  triage: { title: 'Nothing waiting for triage', description: 'New requests and ones waiting for details show here.' },
  mine: { title: 'No tasks assigned to you', description: 'Requests you are assigned or reviewing appear here.' },
  all: { title: 'No requests yet', description: 'Requests from the team and the public portal appear here.' },
  resolved: { title: 'No resolved requests', description: 'Finished requests move here.' },
};

export default function IntakePage() {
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
        <EmptyState title="Intake is not available to guests" description="Ask a member of your firm to raise a request for you." />
      </div>
    );
  }

  const copy = VIEW_COPY[view];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Intake"
        subtitle={team ? 'One queue for requests from the firm and the public portal. Triaged, routed and tracked.' : 'Requests you have sent to Legal, and their status.'}
        actions={(
          <>
            {admin && (
              <Link href="/settings?tab=intake" className="inline-flex h-9 items-center gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3.5 text-sm font-medium text-fg hover:bg-surface-3">
                <Settings2 className="h-4 w-4" aria-hidden />Portal and routing
              </Link>
            )}
            <Button onClick={() => setNewOpen(true)}>
              <SquarePen className="h-4 w-4" aria-hidden />New request
            </Button>
          </>
        )}
      />

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-5 md:px-8">
        {team && (
          <Tabs value={view} onValueChange={(v) => setView(v as View)}>
            <TabsList aria-label="Queue views">
              <TabsTrigger value="triage">Triage</TabsTrigger>
              <TabsTrigger value="mine">My tasks</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="resolved">Resolved</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Search requests"
            placeholder="Search title, reference or requester"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="w-full sm:w-72"
          />
          <Select aria-label="Filter by priority" className="w-36" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="">Any priority</option>
            {(Object.keys(PRIORITY_LABEL) as Array<keyof typeof PRIORITY_LABEL>).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
          </Select>
          <Select aria-label="Filter by type" className="w-48" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Any type</option>
            {(types.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
          {team && (
            <Select aria-label="Filter by assignee" className="w-44" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Anyone</option>
              <option value="me">Assigned to me</option>
              <option value="unassigned">Unassigned</option>
              {(members.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          )}
        </div>

        {list.isError ? (
          <EmptyState icon={<Inbox className="h-6 w-6" />} title="Requests could not be loaded" description="Check your connection and try again." action={<Button variant="secondary" onClick={() => void list.refetch()}>Try again</Button>} />
        ) : (
          <QueueList
            rows={list.data}
            loading={list.isLoading}
            canManage={team}
            members={members.data ?? []}
            empty={team ? copy : { title: 'No requests yet', description: 'Requests you send to Legal appear here, with their status.' }}
          />
        )}
      </div>

      <NewRequestDialog open={newOpen} onOpenChange={setNewOpen} types={types.data ?? []} />
    </div>
  );
}
