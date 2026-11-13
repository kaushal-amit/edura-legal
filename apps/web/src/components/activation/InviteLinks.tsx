'use client';
// Phase 13 — A1: copyable invite links on Settings → Members (they work when email delivery is off). The link is
// shown once, when it is created; the list shows each link's role, expiry and state, with Revoke.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Link2, Trash2 } from 'lucide-react';
import type { CreatedInviteLinkDTO, EmailStatusDTO, InviteLinkDTO, InviteLinkRole, MeDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { intlLocale } from '@/i18n/format';
import { Badge, Button, Card, Input, Notice, Select, StatusDot, Switch } from '@/components/ui';

const linksKey = ['admin', 'invite-links'] as const;

export function InviteLinksCard({ me }: { me: MeDTO }) {
  const t = useTranslations('activationP13.invites');
  const locale = useLocale();
  const qc = useQueryClient();
  const [role, setRole] = useState<InviteLinkRole>('member');
  const [days, setDays] = useState(7);
  const [singleUse, setSingleUse] = useState(true);
  const [fresh, setFresh] = useState<CreatedInviteLinkDTO | null>(null);
  const links = useQuery({ queryKey: linksKey, queryFn: () => api.get<InviteLinkDTO[]>('/admin/invite-links') });
  const email = useQuery({ queryKey: ['email', 'status'], queryFn: () => api.get<EmailStatusDTO>('/email/status'), staleTime: 5 * 60_000 });
  const roles: InviteLinkRole[] = me.role === 'owner' ? ['member', 'viewer', 'admin'] : ['member', 'viewer'];

  const create = useMutation({
    mutationFn: () => api.post<CreatedInviteLinkDTO>('/admin/invite-links', { role, expiresInDays: days, singleUse }),
    onSuccess: (res) => { setFresh(res); void copy(res.url); void qc.invalidateQueries({ queryKey: linksKey }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/admin/invite-links/${id}`),
    onSuccess: (_d, id) => { if (fresh?.link.id === id) setFresh(null); toast.success(t('revoked')); void qc.invalidateQueries({ queryKey: linksKey }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); toast.success(t('copied')); } catch { /* clipboard blocked: the field stays selectable */ }
  }
  const fmt = (iso: string) => new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short' }).format(new Date(iso));
  const active = (links.data ?? []).filter((l) => l.state === 'active');

  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-ui font-medium text-fg"><Link2 className="h-4 w-4 text-fg-subtle" aria-hidden />{t('title')}</div>
      <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{t('description')}</p>
      {email.data?.banner && <Notice tone="warning" className="mt-3">{t('emailOff')}</Notice>}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          {t('role')}
          <Select className="w-32" value={role} onChange={(e) => setRole(e.target.value as InviteLinkRole)}>
            {roles.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-fg-muted">
          {t('expires')}
          <Select className="w-32" value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 7, 14, 30].map((d) => <option key={d} value={d}>{t('days', { count: d })}</option>)}
          </Select>
        </label>
        <label className="flex h-8 items-center gap-2 text-ui text-fg">
          <Switch checked={singleUse} onCheckedChange={setSingleUse} aria-label={t('singleUse')} />{t('singleUse')}
        </label>
        <Button variant="secondary" loading={create.isPending} onClick={() => create.mutate()}><Link2 className="h-4 w-4" />{t('create')}</Button>
      </div>

      {fresh && (
        <div className="mt-3 rounded-md border border-border bg-surface-sunken p-3">
          <p className="text-xs text-fg-muted">{t('createdHint')}</p>
          <div className="mt-2 flex gap-2">
            <Input readOnly value={fresh.url} aria-label={t('linkLabel')} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-xs" />
            <Button variant="secondary" onClick={() => void copy(fresh.url)}><Copy className="h-4 w-4" />{t('copy')}</Button>
          </div>
        </div>
      )}

      {active.length > 0 && (
        <ul className="mt-3 divide-y divide-border rounded-md border border-border">
          {active.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-ui">
              <StatusDot tone="positive" label={t('active')} />
              <Badge>{t(`roles.${l.role}`)}</Badge>
              <span className="text-xs text-fg-subtle">{l.singleUse ? t('singleUseShort') : t('uses', { count: l.useCount })}</span>
              <span className="flex-1 text-xs text-fg-subtle">{t('until', { date: fmt(l.expiresAt) })}</span>
              <Button variant="ghost" size="sm" loading={revoke.isPending && revoke.variables === l.id} onClick={() => revoke.mutate(l.id)}>
                <Trash2 className="h-3.5 w-3.5" />{t('revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
