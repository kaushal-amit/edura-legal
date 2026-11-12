'use client';
// Phase 8 — M: Settings → Email (per-user email preferences plus, for admins, the transport status and a test email),
// and the admin banner shown while the email transport is `log`.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailWarning } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { EmailPreferencesDTO, EmailStatusDTO, UpdateEmailPreferencesInput } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Skeleton, Switch } from '@/components/ui';
import { SectionHeading } from './ProfileMemory';

/** Admin-only banner: outbound email is only being logged. Mount it in the app shell (see the Phase 8 — M report). */
export function EmailTransportBanner({ compact = false }: { compact?: boolean }) {
  const tr = useTranslations('emailP8');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const status = useQuery({
    queryKey: ['email', 'status'], queryFn: () => api.get<EmailStatusDTO>('/email/status'), enabled: admin, staleTime: 5 * 60_000,
  });
  if (!admin || !status.data?.banner) return null;
  return (
    <div role="alert" className={compact ? 'flex items-start gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-[13px]' : 'flex items-start gap-2 border-b border-caution/40 bg-caution-soft px-4 py-2 text-[13px]'}>
      <MailWarning className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden />
      <div>
        <span className="font-medium">{tr('bannerTitle')}</span>{' '}
        <span className="text-fg-muted">{status.data.misconfigured ? status.data.message : tr('bannerBody')}</span>
      </div>
    </div>
  );
}

export function EmailPrefsSection() {
  const tr = useTranslations('emailP8');
  const qc = useQueryClient();
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const prefs = useQuery({ queryKey: ['email', 'prefs'], queryFn: () => api.get<EmailPreferencesDTO>('/email/preferences') });
  const status = useQuery({ queryKey: ['email', 'status'], queryFn: () => api.get<EmailStatusDTO>('/email/status'), enabled: admin });

  const save = useMutation({
    mutationFn: (body: UpdateEmailPreferencesInput) => api.put<EmailPreferencesDTO>('/email/preferences', body),
    onSuccess: (data) => { qc.setQueryData(['email', 'prefs'], data); toast.success(tr('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ queued: true; transport: string }>('/email/test', {}),
    onSuccess: (r) => toast.success(r.transport === 'log' ? tr('testLogged') : tr('testQueued')),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const p = prefs.data;
  return (
    <section>
      <SectionHeading title={tr('title')} description={tr('description')} />
      {admin && <div className="mb-4"><EmailTransportBanner compact /></div>}
      {admin && status.data && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="text-[13px]">
            <div className="flex items-center gap-2 font-medium">{tr('transport')} <Badge tone={status.data.banner ? 'caution' : 'positive'}>{status.data.transport}</Badge></div>
            <p className="mt-1 text-fg-muted">{tr('from', { from: status.data.from })}</p>
          </div>
          <Button variant="outline" onClick={() => test.mutate()} disabled={test.isPending}>{tr('sendTest')}</Button>
        </Card>
      )}
      {prefs.isLoading && <Skeleton className="h-64 rounded-lg" />}
      {prefs.isError && <p className="text-[13px] text-danger">{errorMessage(prefs.error)}</p>}
      {p && (
        <Card className="divide-y divide-border">
          {!p.delivering && <p className="px-4 py-3 text-[13px] text-fg-muted">{tr('notDelivering')}</p>}
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div>
              <div className="text-[13px] font-medium">{tr('digest')}</div>
              <p className="text-[12px] text-fg-muted">{tr('digestHelp')}</p>
            </div>
            <Switch aria-label={tr('digest')} checked={p.digest} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ digest: v })} />
          </div>
          {p.types.map((t) => (
            <div key={t.type} className="flex items-center justify-between gap-4 px-4 py-3">
              <div>
                <div className="text-[13px] font-medium">{t.label}</div>
                <p className="text-[12px] text-fg-muted">{t.description}</p>
              </div>
              <Switch aria-label={t.label} checked={t.enabled} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ types: { [t.type]: v } })} />
            </div>
          ))}
          <p className="px-4 py-3 text-[12px] text-fg-subtle">{tr('privacy')}</p>
        </Card>
      )}
    </section>
  );
}
