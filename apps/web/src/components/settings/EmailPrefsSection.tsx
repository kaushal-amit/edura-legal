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
import Link from 'next/link';
import { Badge, Button, Card, ErrorState, Notice, Popover, PopoverContent, PopoverTrigger, SettingsCard, SettingsRow, Skeleton, Switch } from '@/components/ui';
import { SettingsSection } from '@/components/ui';

/** Admin-only banner: outbound email is only being logged. Mount it in the app shell (see the Phase 8 — M report). */
export function EmailTransportBanner({ compact = false, variant }: { compact?: boolean; variant?: 'banner' | 'compact' | 'pill' }) {
  const tr = useTranslations('emailP8');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const status = useQuery({
    queryKey: ['email', 'status'], queryFn: () => api.get<EmailStatusDTO>('/email/status'), enabled: admin, staleTime: 5 * 60_000,
  });
  if (!admin || !status.data?.banner) return null;
  const body = status.data.misconfigured ? status.data.message : tr('bannerBody');
  const mode = variant ?? (compact ? 'compact' : 'banner');
  // Phase 9: in the app shell this is a compact status pill in the top bar (admins only), not a full-width banner.
  if (mode === 'pill') {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" role="status" aria-label={tr('bannerTitle')}
            className="mr-1 inline-flex h-7 items-center gap-1.5 rounded-full border border-caution/30 bg-caution-soft px-2.5 text-xs font-medium text-caution transition-colors hover:border-caution/50">
            <MailWarning className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="max-lg:sr-only">{tr('pillLabel')}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[360px] p-4">
          <p className="text-ui font-medium text-fg">{tr('bannerTitle')}</p>
          <p className="mt-1 text-ui leading-relaxed text-fg-muted">{body}</p>
          <Link href="/settings?tab=email" className="mt-3 inline-flex text-ui font-medium text-accent underline-offset-2 hover:underline">{tr('openSettings')}</Link>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Notice tone="warning" icon={<MailWarning />} title={tr('bannerTitle')} role="alert"
      className={mode === 'compact' ? undefined : 'rounded-none border-x-0 border-t-0 px-4'}>
      {body}
    </Notice>
  );
}

export function EmailPrefsSection() {
  const tr = useTranslations('emailP8');
  const qc = useQueryClient();
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const prefs = useQuery({ queryKey: ['email', 'prefs'], queryFn: () => api.get<EmailPreferencesDTO>('/email/preferences') });
  const status = useQuery({ queryKey: ['email', 'status'], queryFn: () => api.get<EmailStatusDTO>('/email/status'), enabled: admin });

  // Toggles apply at once and roll back if the save fails.
  const save = useMutation({
    mutationFn: (body: UpdateEmailPreferencesInput) => api.put<EmailPreferencesDTO>('/email/preferences', body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: ['email', 'prefs'] });
      const prev = qc.getQueryData<EmailPreferencesDTO>(['email', 'prefs']);
      if (prev) {
        qc.setQueryData<EmailPreferencesDTO>(['email', 'prefs'], {
          ...prev,
          digest: body.digest ?? prev.digest,
          types: prev.types.map((ty) => (body.types && ty.type in body.types ? { ...ty, enabled: Boolean((body.types as Record<string, boolean>)[ty.type]) } : ty)),
        });
      }
      return { prev };
    },
    onSuccess: (data) => { qc.setQueryData(['email', 'prefs'], data); toast.success(tr('saved')); },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(['email', 'prefs'], ctx.prev); toast.error(errorMessage(e)); },
  });
  const test = useMutation({
    mutationFn: () => api.post<{ queued: true; transport: string }>('/email/test', {}),
    onSuccess: (r) => toast.success(r.transport === 'log' ? tr('testLogged') : tr('testQueued')),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const p = prefs.data;
  const tq = useTranslations('quickwinsP14.wording');
  return (
    <SettingsSection title={tr('title')} description={tr('description')}>
      {admin && <EmailTransportBanner compact />}
      {admin && status.data && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="text-ui">
            <div className="flex items-center gap-2 font-medium">{tr('transport')} <Badge variant="dot" tone={status.data.banner ? 'caution' : 'positive'}>{status.data.transport}</Badge></div>
            <p className="mt-1 text-fg-muted">{tr('from', { from: status.data.from })}</p>
            {/* Phase 14 — F1: the server-setup detail lives here, in the admin settings help, not in banners. */}
            {status.data.banner && <p className="mt-1 max-w-xl text-xs text-fg-subtle">{tq('emailSetupHint')}</p>}
          </div>
          <Button variant="secondary" onClick={() => test.mutate()} disabled={test.isPending}>{tr('sendTest')}</Button>
        </Card>
      )}
      {prefs.isLoading && <Skeleton className="h-64 rounded-lg" />}
      {prefs.isError && <ErrorState title={tr('title')} description={errorMessage(prefs.error)} onRetry={() => prefs.refetch()} />}
      {p && (
        <>
          {!p.delivering && <Notice tone="warning">{tr('notDelivering')}</Notice>}
          <SettingsCard>
            <SettingsRow label={tr('digest')} description={tr('digestHelp')}>
              <Switch aria-label={tr('digest')} checked={p.digest} onCheckedChange={(v) => save.mutate({ digest: v })} />
            </SettingsRow>
            {p.types.map((t) => (
              <SettingsRow key={t.type} label={t.label} description={t.description}>
                <Switch aria-label={t.label} checked={t.enabled} onCheckedChange={(v) => save.mutate({ types: { [t.type]: v } })} />
              </SettingsRow>
            ))}
          </SettingsCard>
          <p className="text-xs text-fg-subtle">{tr('privacy')}</p>
        </>
      )}
    </SettingsSection>
  );
}
