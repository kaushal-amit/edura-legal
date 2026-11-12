'use client';
/** Settings → Office add-ins: install links, pairing codes, and connected add-in sessions. */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, Copy, Download, ExternalLink, KeyRound, Mail, MonitorSmartphone, FileText, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, EmptyState, Notice, Skeleton, buttonVariants } from '@/components/ui';
import { SettingsSection } from '@/components/ui';
import { confirmAsync } from '@/components/common/confirm';

interface AddinCode { code: string; expiresAt: string }
interface AddinSession { id: string; createdAt: string; expiresAt: string; ip: string | null; userAgent: string | null; current: boolean }

/** A readable client name from the user agent the add-in sent when it paired. */
function clientName(ua: string | null, t: ReturnType<typeof useTranslations>): string {
  if (!ua) return t('clientOfficeAddin');
  const os = /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Android/i.test(ua) ? 'Android' : null;
  const where = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'Office';
  const base = where === 'Office' ? t('clientOffice') : t('clientOfficeOr', { where });
  return os ? t('clientOnOs', { base, os }) : base;
}

function useCountdown(until: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const left = Math.max(0, new Date(until).getTime() - now);
  if (left === 0) return 'expired';
  const m = Math.floor(left / 60_000); const s = Math.floor((left % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function AddinsSection() {
  const t = useTranslations('settingsL.addins');
  const me = useMe();
  const qc = useQueryClient();
  const [code, setCode] = useState<AddinCode | null>(null);
  const [copied, setCopied] = useState(false);
  const countdown = useCountdown(code?.expiresAt ?? null);
  const guest = me.data?.role === 'guest';

  const sessions = useQuery({
    queryKey: ['addin-sessions'],
    queryFn: () => api.get<AddinSession[]>('/auth/addin/sessions'),
    enabled: !!me.data && !guest,
  });

  const generate = useMutation({
    mutationFn: () => api.post<AddinCode>('/auth/addin/code'),
    onSuccess: (c) => { setCode(c); setCopied(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/auth/addin/sessions/${id}`),
    onSuccess: () => { toast.success(t('revoked')); void qc.invalidateQueries({ queryKey: ['addin-sessions'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  async function copy() {
    if (!code) return;
    try { await navigator.clipboard.writeText(code.code); setCopied(true); } catch { toast.error(t('copyBlocked')); }
  }

  if (me.isLoading) return <Skeleton className="h-40" />;
  if (guest) {
    return (
      <SettingsSection title={t('title')}>
        <Notice tone="neutral">{t('guestBlocked')}</Notice>
      </SettingsSection>
    );
  }

  return (
    <div className="flex flex-col gap-10">
      <SettingsSection
          title={t('title')}
          description={t('description')}>
        <div className="grid gap-3 md:grid-cols-2">
          {([
            { host: 'word', name: 'Word', icon: FileText, textKey: 'wordText' },
            { host: 'outlook', name: 'Outlook', icon: Mail, textKey: 'outlookText' },
          ] as const).map((h) => (
            <Card key={h.host} className="flex flex-col gap-3 p-4">
              <div className="flex items-center gap-2">
                <h.icon className="h-4 w-4 text-accent" aria-hidden />
                <h3 className="text-sm font-semibold">{h.name}</h3>
              </div>
              <p className="text-ui leading-relaxed text-fg-muted">{t(h.textKey)}</p>
              <div className="mt-auto flex flex-wrap gap-2">
                <a href={`/addin/manifest/${h.host}.xml?download=1`} download className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                  <Download className="h-3.5 w-3.5" />{t('manifest')}
                </a>
                <a href={`/addin/${h.host}?harness=1`} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
                  <ExternalLink className="h-3.5 w-3.5" />{t('tryInBrowser')}
                </a>
              </div>
            </Card>
          ))}
        </div>
        <ol className="mt-4 list-decimal space-y-1 pl-5 text-ui leading-relaxed text-fg-muted">
          <li>{t('step1')}</li>
          <li>{t.rich('step2', { b: (c) => <strong>{c}</strong> })}</li>
        </ol>
      </SettingsSection>

      <SettingsSection title={t('pairingTitle')} description={t('pairingDescription')}>
        <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          {code && countdown !== 'expired' ? (
            <>
              <code className="rounded-md border border-border bg-surface-sunken px-4 py-2 text-center font-mono text-2xl tracking-[0.3em]" aria-label={t('pairingTitle')}>{code.code}</code>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void copy()}>{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? t('copied') : t('copy')}</Button>
                <span className="text-xs tabular-nums text-fg-muted" aria-live="polite">{t('expiresIn', { countdown: countdown ?? '' })}</span>
              </div>
            </>
          ) : (
            <p className="text-ui text-fg-muted">{code ? t('codeExpired') : t('noCode')}</p>
          )}
          <Button className="sm:ml-auto" size="sm" onClick={() => generate.mutate()} loading={generate.isPending}>
            <KeyRound className="h-3.5 w-3.5" />{code ? t('newCode') : t('generateCode')}
          </Button>
        </Card>
      </SettingsSection>

      <SettingsSection title={t('connectedTitle')} description={t('connectedDescription')}>
        {sessions.isLoading && <Skeleton className="h-20" />}
        {sessions.data && sessions.data.length === 0 && (
          <Card><EmptyState compact icon={<MonitorSmartphone className="h-5 w-5" />} title={t('emptyTitle')} description={t('emptyDescription')} /></Card>
        )}
        {sessions.data && sessions.data.length > 0 && (
          <Card>
            <ul className="divide-y divide-border">
              {sessions.data.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <MonitorSmartphone className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm">{clientName(s.userAgent, t)}{s.current && <Badge tone="accent">{t('thisSession')}</Badge>}</p>
                    <p className="text-xs text-fg-muted">{t('connectedMeta', { created: fmt(s.createdAt), expires: fmt(s.expiresAt) })}{s.ip ? ` · ${s.ip}` : ''}</p>
                  </div>
                  <Button
                    variant="ghost" size="sm"
                    onClick={() => { void confirmAsync(t('revokeConfirm')).then((ok) => { if (ok) revoke.mutate(s.id); }); }}
                    loading={revoke.isPending && revoke.variables === s.id}
                    aria-label={t('revokeAria', { client: clientName(s.userAgent, t), created: fmt(s.createdAt) })}
                  >
                    <Trash2 className="h-3.5 w-3.5" />{t('revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {sessions.error && <p className="text-sm text-negative">{errorMessage(sessions.error)}</p>}
      </SettingsSection>
    </div>
  );
}
