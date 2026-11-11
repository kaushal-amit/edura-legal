'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Check, ExternalLink, MailPlus, ShieldOff, Undo2, UserMinus, X } from 'lucide-react';
import type { SpaceDetailDTO, SpaceMemberRole, SpaceResourceDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Input, Select, Skeleton, Tooltip } from '@/components/ui';
import { api } from '@/lib/api';
import { RESOURCE_LABELS, useSpaceAction, useSpaceActivity } from './api';
import { RESOURCE_ICONS } from './ShareResourceDialog';

const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function StatusBadge({ r }: { r: SpaceResourceDTO }) {
  if (r.status === 'approved') return <Badge tone="positive">Approved</Badge>;
  if (r.status === 'rejected') return <Badge tone="negative">Rejected</Badge>;
  if (r.status === 'revoked') return <Badge>Revoked</Badge>;
  const waiting = !r.hostApprovedBy ? 'host' : r.needsGuestApproval && !r.guestApprovedBy ? 'guest' : null;
  return <Badge tone="caution">Pending{waiting ? ` · ${waiting} approval` : ''}</Badge>;
}

function ApprovalSteps({ r }: { r: SpaceResourceDTO }) {
  const step = (label: string, who: { name: string } | null, needed = true) => (
    <span className="inline-flex items-center gap-1">
      {who ? <Check className="h-3 w-3 text-positive" /> : <span className="inline-block h-2 w-2 rounded-full border border-border-strong" />}
      <span className={who ? 'text-fg-muted' : 'text-fg-subtle'}>{label}{who ? `: ${who.name}` : needed ? '' : ' (not required)'}</span>
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
      {step('Host', r.hostApprovedBy)}
      {step('Guest', r.guestApprovedBy, r.needsGuestApproval)}
    </div>
  );
}

export function ResourcesTab({ space, onShare }: { space: SpaceDetailDTO; onShare?: () => void }) {
  const act = useSpaceAction(space.id, (v: { rid: string; op: 'approve' | 'reject' | 'revoke' }) =>
    api.post<SpaceDetailDTO>(`/spaces/${space.id}/resources/${v.rid}/${v.op}`, v.op === 'revoke' ? undefined : {}));
  const [filter, setFilter] = useState<'active' | 'all'>('active');
  const list = space.resources.filter((r) => filter === 'all' || r.status === 'pending' || r.status === 'approved');

  if (space.resources.length === 0) {
    return (
      <EmptyState
        title="Nothing shared yet"
        description={onShare ? 'Share a project, thread, matter or contract. It stays pending until both sides approve.' : 'Items the firm shares with you will appear here for your approval.'}
        action={onShare && <Button onClick={onShare}>Share a resource</Button>}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-[13px] text-fg-muted">{space.resourceCount} approved · {space.pendingCount} pending</p>
        <Select value={filter} onChange={(e) => setFilter(e.target.value as 'active' | 'all')} aria-label="Filter shared items" className="w-44">
          <option value="active">Pending and approved</option>
          <option value="all">All, incl. revoked</option>
        </Select>
      </div>
      <Card className="divide-y divide-border">
        {list.map((r) => {
          const Icon = RESOURCE_ICONS[r.resourceType];
          const busy = act.isPending && act.variables?.rid === r.id;
          return (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-fg-subtle">
                {r.title === 'Restricted resource' ? <ShieldOff className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {r.link ? (
                    <Link href={r.link} className="truncate text-[14px] font-medium hover:underline">{r.title || 'Untitled'}</Link>
                  ) : (
                    <span className="truncate text-[14px] font-medium">{r.title || 'Untitled'}</span>
                  )}
                  <span className="text-[11px] text-fg-subtle">{RESOURCE_LABELS[r.resourceType]} · can {r.permission}</span>
                  <StatusBadge r={r} />
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-subtle">
                  <span>Shared by {r.requestedBy?.name ?? 'unknown'} · {fmt(r.createdAt)}</span>
                  {r.status === 'pending' && <ApprovalSteps r={r} />}
                </div>
                {r.note && <p className="mt-1 text-[12px] italic text-fg-muted">&ldquo;{r.note}&rdquo;</p>}
              </div>
              <div className="flex items-center gap-1.5">
                {r.canApproveAs && (
                  <Button size="sm" loading={busy && act.variables?.op === 'approve'} onClick={() => act.mutate({ rid: r.id, op: 'approve' })}>
                    <Check className="h-3.5 w-3.5" />Approve{r.canApproveAs === 'guest' ? ' as guest' : ''}
                  </Button>
                )}
                {r.canReject && (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => act.mutate({ rid: r.id, op: 'reject' })}>
                    <X className="h-3.5 w-3.5" />Reject
                  </Button>
                )}
                {r.canRevoke && (
                  <Tooltip content="Remove access for everyone in this space">
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => act.mutate({ rid: r.id, op: 'revoke' })}>
                      <Undo2 className="h-3.5 w-3.5" />Revoke
                    </Button>
                  </Tooltip>
                )}
                {r.link && (
                  <Link href={r.link} aria-label={`Open ${r.title}`} className="rounded p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </Card>
    </div>
  );
}

const ROLE_LABEL: Record<SpaceMemberRole, string> = { host: 'Host', member: 'Member', guest: 'Guest' };

export function MembersTab({ space, meId }: { space: SpaceDetailDTO; meId: string }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<SpaceMemberRole>('guest');
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const add = useSpaceAction(space.id, () => api.post<SpaceDetailDTO>(`/spaces/${space.id}/members`, { email: email.trim(), role }),
    role === 'guest' ? 'Guest invited' : 'Member added');
  const remove = useSpaceAction(space.id, (userId: string) => api.del<SpaceDetailDTO>(`/spaces/${space.id}/members/${userId}`), 'Removed from space');
  const cancel = useSpaceAction(space.id, (e: string) => api.del<SpaceDetailDTO>(`/spaces/${space.id}/pending-guests?email=${encodeURIComponent(e)}`), 'Invitation withdrawn');
  const internal = space.members.filter((m) => m.role !== 'guest');
  const guests = space.members.filter((m) => m.role === 'guest');

  const row = (m: SpaceDetailDTO['members'][number]) => (
    <li key={m.userId} className="flex items-center gap-3 px-4 py-2.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
        {m.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium">{m.name}{m.userId === meId && <span className="text-fg-subtle"> (you)</span>}</div>
        <div className="truncate text-[11px] text-fg-subtle">{m.email}</div>
      </div>
      <Badge tone={m.role === 'guest' ? 'caution' : m.role === 'host' ? 'accent' : 'neutral'}>{ROLE_LABEL[m.role]}</Badge>
      {space.canManage && m.userId !== space.ownerId && (
        <Tooltip content="Remove from space">
          <button type="button" aria-label={`Remove ${m.name}`} onClick={() => remove.mutate(m.userId)}
            className="rounded p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-negative">
            <UserMinus className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      )}
    </li>
  );

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {space.canManage && (
        <Card className="p-4">
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (valid) add.mutate(undefined, { onSuccess: () => setEmail('') }); }}>
            <div className="min-w-[240px] flex-1">
              <label htmlFor="member-email" className="mb-1.5 block text-xs font-medium text-fg-muted">Invite by email</label>
              <Input id="member-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@client.com" />
            </div>
            <Select value={role} onChange={(e) => setRole(e.target.value as SpaceMemberRole)} aria-label="Role" className="w-48">
              <option value="guest">Guest (external)</option>
              <option value="member">Member (internal)</option>
              <option value="host">Host (internal)</option>
            </Select>
            <Button type="submit" disabled={!valid} loading={add.isPending}><MailPlus className="h-4 w-4" />Invite</Button>
          </form>
          <p className="mt-2 text-xs text-fg-subtle">
            Guests get a workspace invitation and join this space when they sign up or sign in with that email. They only see what both sides approve.
          </p>
        </Card>
      )}
      <section>
        <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Firm ({internal.length})</h3>
        <Card><ul className="divide-y divide-border">{internal.map(row)}</ul></Card>
      </section>
      <section>
        <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
          {space.counterpartyName || 'External'} guests ({guests.length})
        </h3>
        <Card>
          {guests.length === 0 && space.pendingGuests.length === 0 ? (
            <p className="px-4 py-3 text-[13px] text-fg-muted">No guests yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {guests.map(row)}
              {space.pendingGuests.map((g) => (
                <li key={g.email} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-border-strong text-[11px] text-fg-subtle">?</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px]">{g.email}</div>
                    <div className="text-[11px] text-fg-subtle">Invited {fmt(g.invitedAt)} · has not joined yet</div>
                  </div>
                  <Badge>Pending</Badge>
                  <Button size="sm" variant="ghost" onClick={() => cancel.mutate(g.email)}>Withdraw</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </div>
  );
}

const ACTION_TEXT: Record<string, (m: Record<string, unknown>) => string> = {
  'space.create': () => 'created the space',
  'space.update': (m) => `updated ${Array.isArray(m.fields) ? (m.fields as string[]).join(', ') : 'the space'}`,
  'space.member_add': (m) => (m.joined ? 'joined the space' : m.pending ? `invited ${String(m.email)} as a guest` : `added ${String(m.email ?? 'a member')} as ${String(m.role)}`),
  'space.member_remove': (m) => (m.pending ? `withdrew the invitation for ${String(m.email)}` : m.left ? 'left the space' : 'removed a member'),
  'space.resource_request': (m) => `shared "${String(m.title ?? 'a resource')}" (${String(m.permission ?? 'view')})`,
  'space.resource_approve': (m) => (m.status === 'approved' ? `"${String(m.title ?? 'resource')}" is now approved` : `approved "${String(m.title ?? 'a resource')}" as ${String(m.side ?? 'host')}`),
  'space.resource_revoke': (m) => (m.decision === 'reject' ? 'rejected a shared resource' : 'revoked a shared resource'),
};

export function ActivityTab({ spaceId }: { spaceId: string }) {
  const activity = useSpaceActivity(spaceId);
  if (activity.isLoading) return <div className="space-y-2">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10" />)}</div>;
  if (activity.isError || !activity.data?.length) return <EmptyState title="No activity yet" />;
  return (
    <Card className="max-w-3xl">
      <ol className="divide-y divide-border">
        {activity.data.map((e) => (
          <li key={e.id} className="flex items-baseline gap-3 px-4 py-2.5 text-[13px]">
            <span className="w-32 shrink-0 text-[11px] text-fg-subtle">{fmt(e.createdAt)}</span>
            <span>
              <span className="font-medium">{e.user?.name ?? 'System'}</span>{' '}
              <span className="text-fg-muted">{(ACTION_TEXT[e.action] ?? (() => e.action))(e.metadata)}</span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
