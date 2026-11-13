'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { Check, ExternalLink, MailPlus, ShieldOff, Undo2, UserMinus, X } from 'lucide-react';
import type { SpaceDetailDTO, SpaceMemberRole, SpaceResourceDTO } from '@edura/shared';
import { Avatar, Badge, Button, Card, EmptyState, ErrorState, Input, Select, Skeleton, SkeletonRows, StatusDot, Tooltip } from '@/components/ui';
import { Form, FormField, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useSpaceAction, useSpaceActivity } from './api';
import { RESOURCE_ICONS } from './ShareResourceDialog';

const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function StatusBadge({ r }: { r: SpaceResourceDTO }) {
  const t = useTranslations('spaces.tabs');
  if (r.status === 'approved') return <StatusDot tone="positive" label={t('approved')} className="text-xs" />;
  if (r.status === 'rejected') return <StatusDot tone="negative" label={t('rejected')} className="text-xs" />;
  if (r.status === 'revoked') return <StatusDot tone="neutral" label={t('revoked')} className="text-xs" />;
  // Phase 14 — F1: the guest side has not approved yet (including items shared before the guest joined).
  const waiting = !r.hostApprovedBy ? 'host' : r.needsGuestApproval && !r.guestApprovedBy ? 'guest' : null;
  return <StatusDot tone="caution" label={`${t('pending')}${waiting ? ` · ${t(waiting === 'host' ? 'hostApproval' : 'guestApproval')}` : ''}`} className="text-xs" />;
}

function ApprovalSteps({ r }: { r: SpaceResourceDTO }) {
  const t = useTranslations('spaces.tabs');
  const step = (label: string, who: { name: string } | null, needed = true) => (
    <span className="inline-flex items-center gap-1">
      {who ? <Check className="h-3 w-3 text-positive" /> : <span className="inline-block h-2 w-2 rounded-full border border-border-strong" />}
      <span className={who ? 'text-fg-muted' : 'text-fg-subtle'}>{label}{who ? `: ${who.name}` : needed ? '' : ` ${t('notRequired')}`}</span>
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-2xs">
      {step(t('host'), r.hostApprovedBy)}
      {step(t('guest'), r.guestApprovedBy, r.needsGuestApproval)}
    </div>
  );
}

export function ResourcesTab({ space, onShare }: { space: SpaceDetailDTO; onShare?: () => void }) {
  const t = useTranslations('spaces.tabs');
  const ts = useTranslations('spaces');
  const act = useSpaceAction(space.id, (v: { rid: string; op: 'approve' | 'reject' | 'revoke' }) =>
    api.post<SpaceDetailDTO>(`/spaces/${space.id}/resources/${v.rid}/${v.op}`, v.op === 'revoke' ? undefined : {}));
  const [filter, setFilter] = useState<'active' | 'all'>('active');
  const list = space.resources.filter((r) => filter === 'all' || r.status === 'pending' || r.status === 'approved');

  if (space.resources.length === 0) {
    return (
      <EmptyState
        title={t('nothingSharedTitle')}
        description={onShare ? t('nothingSharedHost') : t('nothingSharedGuest')}
        action={onShare && <Button onClick={onShare}>{t('shareResource')}</Button>}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui text-fg-muted">{t('counts', { approved: space.resourceCount, pending: space.pendingCount })}</p>
        <Select value={filter} onChange={(e) => setFilter(e.target.value as 'active' | 'all')} aria-label={t('filterShared')} className="w-44">
          <option value="active">{t('pendingAndApproved')}</option>
          <option value="all">{t('allInclRevoked')}</option>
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
                    <Link href={r.link} className="truncate text-ui font-medium hover:underline">{r.title || t('untitled')}</Link>
                  ) : (
                    <span className="truncate text-ui font-medium">{r.title || t('untitled')}</span>
                  )}
                  <span className="text-2xs text-fg-subtle">{ts(`resourceType.${r.resourceType}`)} · {t(r.permission === 'edit' ? 'canEdit' : 'canView')}</span>
                  <StatusBadge r={r} />
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-fg-subtle">
                  <span>{t('sharedBy', { name: r.requestedBy?.name ?? t('unknown'), date: fmt(r.createdAt) })}</span>
                  {r.status === 'pending' && <ApprovalSteps r={r} />}
                </div>
                {r.note && <p className="mt-1 border-l-2 border-border-strong pl-2 text-xs italic text-fg-muted">&ldquo;{r.note}&rdquo;</p>}
                {r.reconfirm && <p className="mt-1 text-xs text-caution">{t('reconfirmNote')}</p>}
              </div>
              <div className="flex items-center gap-1.5">
                {r.canApproveAs && (
                  <Button size="sm" loading={busy && act.variables?.op === 'approve'} onClick={() => act.mutate({ rid: r.id, op: 'approve' })}>
                    <Check className="h-3.5 w-3.5" />{r.canApproveAs === 'guest' ? t('approveAsGuest') : t('approve')}
                  </Button>
                )}
                {r.canReject && (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => act.mutate({ rid: r.id, op: 'reject' })}>
                    <X className="h-3.5 w-3.5" />{t('reject')}
                  </Button>
                )}
                {r.canRevoke && (
                  <Tooltip content={t('revokeHint')}>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => act.mutate({ rid: r.id, op: 'revoke' })}>
                      <Undo2 className="h-3.5 w-3.5" />{t('revoke')}
                    </Button>
                  </Tooltip>
                )}
                {r.link && (
                  <Link href={r.link} aria-label={t('openTitle', { title: r.title })} className="rounded p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg">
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

// Same limits as the API (AddSpaceMemberSchema).
const inviteSchema = z.object({
  email: z.string().trim().min(1).email().max(320),
  role: z.enum(['host', 'space_admin', 'member', 'guest']),
});

export function MembersTab({ space, meId }: { space: SpaceDetailDTO; meId: string }) {
  const t = useTranslations('spaces.tabs');
  // Same limits as the API (AddSpaceMemberSchema).
  const form = useZodForm(inviteSchema, { defaultValues: { email: '', role: 'guest' } });
  const role = form.watch('role');
  const add = useSpaceAction(space.id, (v: z.output<typeof inviteSchema>) => api.post<SpaceDetailDTO>(`/spaces/${space.id}/members`, v),
    role === 'guest' ? t('guestInvited') : t('memberAdded'));
  const remove = useSpaceAction(space.id, (userId: string) => api.del<SpaceDetailDTO>(`/spaces/${space.id}/members/${userId}`), t('removedFromSpace'));
  const cancel = useSpaceAction(space.id, (e: string) => api.del<SpaceDetailDTO>(`/spaces/${space.id}/pending-guests?email=${encodeURIComponent(e)}`), t('invitationWithdrawn'));
  const internal = space.members.filter((m) => m.role !== 'guest');
  const guests = space.members.filter((m) => m.role === 'guest');

  const row = (m: SpaceDetailDTO['members'][number]) => (
    <li key={m.userId} className="flex items-center gap-3 px-4 py-2.5">
      <Avatar name={m.name} size="md" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui font-medium">{m.name}{m.userId === meId && <span className="text-fg-subtle"> {t('you')}</span>}</div>
        <div className="truncate text-2xs text-fg-subtle">{m.email}</div>
      </div>
      <Badge variant={m.role === 'guest' ? 'soft' : 'outline'} tone={m.role === 'guest' ? 'caution' : 'neutral'}>{t(`role.${m.role}`)}</Badge>
      {space.canManage && m.userId !== space.ownerId && (
        <Tooltip content={t('removeFromSpace')}>
          <button type="button" aria-label={t('removeMember', { name: m.name })} onClick={() => remove.mutate(m.userId)}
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
          <Form form={form} className="flex flex-col gap-2 sm:flex-row sm:items-start" onSubmit={(v) => add.mutateAsync(v).then(() => form.reset({ email: '', role: v.role })).catch(() => undefined)}>
            <FormField form={form} name="email" label={t('inviteByEmail')} required className="min-w-0 flex-1">
              {(f) => <Input type="email" autoComplete="off" inputMode="email" placeholder="name@client.com" {...f} />}
            </FormField>
            <FormField form={form} name="role" label={t('roleLabel')} className="sm:w-48">
              {(f) => (
                <Select {...f}>
                  <option value="guest">{t('roleGuestExternal')}</option>
                  <option value="member">{t('roleMemberInternal')}</option>
                  <option value="host">{t('roleHostInternal')}</option>
                  <option value="space_admin">{t('roleAdminInternal')}</option>
                </Select>
              )}
            </FormField>
            <SubmitButton form={form} loading={add.isPending} className="sm:mt-[22px]"><MailPlus className="h-4 w-4" />{t('invite')}</SubmitButton>
          </Form>
          <p className="mt-2 text-xs text-fg-subtle">
            {t('inviteHint')}
          </p>
        </Card>
      )}
      <section>
        <h3 className="eyebrow mb-2 ">{t('firmCount', { count: internal.length })}</h3>
        <Card><ul className="divide-y divide-border">{internal.map(row)}</ul></Card>
      </section>
      <section>
        <h3 className="eyebrow mb-2 ">
          {t('guestsCount', { party: space.counterpartyName || t('external'), count: guests.length })}
        </h3>
        <Card>
          {guests.length === 0 && space.pendingGuests.length === 0 ? (
            <p className="px-4 py-3 text-ui text-fg-muted">{t('noGuests')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {guests.map(row)}
              {space.pendingGuests.map((g) => (
                <li key={g.email} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed border-border-strong text-2xs text-fg-subtle">?</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-ui">{g.email}</div>
                    <div className="text-2xs text-fg-subtle">{t('invitedNotJoined', { date: fmt(g.invitedAt) })}</div>
                  </div>
                  <Badge>{t('pending')}</Badge>
                  <Button size="sm" variant="ghost" onClick={() => cancel.mutate(g.email)}>{t('withdraw')}</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </div>
  );
}

type Tr = (key: string, values?: Record<string, string | number>) => string;
export const ACTION_TEXT: Record<string, (m: Record<string, unknown>, t: Tr) => string> = {
  'space.create': (_m, t) => t('createdSpace'),
  'space.update': (m, t) => (Array.isArray(m.fields) ? t('updatedFields', { fields: (m.fields as string[]).join(', ') }) : t('updatedSpace')),
  'space.member_add': (m, t) => (m.joined ? t('joinedSpace') : m.pending ? t('invitedGuest', { email: String(m.email) }) : t('addedMember', { who: String(m.email ?? t('aMember')), role: String(m.role) })),
  'space.member_remove': (m, t) => (m.pending ? t('withdrewInvitation', { email: String(m.email) }) : m.left ? t('leftSpace') : t('removedMember')),
  'space.resource_request': (m, t) => (typeof m.reconfirm === 'number' ? t('reconfirmRequested', { count: m.reconfirm }) : t('sharedResource', { title: String(m.title ?? t('aResource')), permission: String(m.permission ?? 'view') })),
  'space.resource_approve': (m, t) => (m.status === 'approved' ? t('nowApproved', { title: String(m.title ?? t('resourceLower')) }) : t('approvedAs', { title: String(m.title ?? t('aResource')), side: String(m.side ?? 'host') })),
  'space.resource_revoke': (m, t) => (m.decision === 'reject' ? t('rejectedResource') : t('revokedResource')),
};

export function ActivityTab({ spaceId }: { spaceId: string }) {
  const t = useTranslations('spaces.tabs');
  const activity = useSpaceActivity(spaceId);
  if (activity.isLoading) return <SkeletonRows rows={5} />;
  if (activity.isError) return <ErrorState description={t('activityError')} onRetry={() => void activity.refetch()} />;
  if (!activity.data?.length) return <EmptyState title={t('noActivity')} />;
  return (
    <Card className="max-w-3xl">
      <ol className="divide-y divide-border">
        {activity.data.map((e) => (
          <li key={e.id} className="flex items-baseline gap-3 px-4 py-2.5 text-ui">
            <span className="w-24 shrink-0 text-xs tabular-nums text-fg-subtle sm:w-32">{fmt(e.createdAt)}</span>
            <span>
              <span className="font-medium">{e.user?.name ?? t('system')}</span>{' '}
              <span className="text-fg-muted">{(ACTION_TEXT[e.action] ?? (() => e.action))(e.metadata, t)}</span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
