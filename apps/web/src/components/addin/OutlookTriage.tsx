'use client';
/** Phase 7 F4 (Outlook pane): "Triage my inbox" over the user's connected mailboxes, and a project suggestion for the open email. */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Inbox, Sparkles } from 'lucide-react';
import type { AddinEmailInput, MailboxConnectionDTO, TriageItemDTO, TriageResultDTO } from '@edura/shared';
import { Badge, Button, Select } from '@/components/ui';
import { addinApi, addinErrorMessage } from './api';
import { openInBrowser } from './office';
import { Notice, SectionTitle, useAddinProjects } from './ui';

const CONFIDENCE_TONE = { high: 'positive', medium: 'caution', low: 'neutral' } as const;

export function TriageSection() {
  const t = useTranslations('filesP7.triage');
  const connections = useQuery({ queryKey: ['addin', 'mail-connections'], queryFn: () => addinApi.get<MailboxConnectionDTO[]>('/mail/connections') });
  const projects = useAddinProjects(true);
  const active = (connections.data ?? []).filter((c) => c.status === 'active');
  const [connectionId, setConnectionId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TriageResultDTO | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [override, setOverride] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!connectionId && active.length) setConnectionId(active[0]!.id);
  }, [active, connectionId]);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await addinApi.post<TriageResultDTO>('/outlook-p7/triage', { connectionId, limit: 15 }));
    } catch (e) {
      setError(addinErrorMessage(e) || t('failed'));
    } finally {
      setBusy(false);
    }
  }

  const patch = (item: TriageItemDTO) => setResult((r) => (r ? { ...r, items: r.items.map((i) => (i.id === item.id ? item : i)) } : r));

  async function apply(item: TriageItemDTO) {
    setRowBusy(item.id);
    try {
      const chosen = override[item.id];
      const updated = await addinApi.post<TriageItemDTO>(`/outlook-p7/triage/items/${item.id}/apply`, chosen ? { projectId: chosen } : {});
      patch(updated);
      toast.success(t('applied', { name: updated.suggestion.name ?? '' }));
    } catch (e) {
      toast.error(addinErrorMessage(e) || t('applyFailed'));
    } finally {
      setRowBusy(null);
    }
  }

  async function dismiss(item: TriageItemDTO) {
    setRowBusy(item.id);
    try { patch(await addinApi.post<TriageItemDTO>(`/outlook-p7/triage/items/${item.id}/dismiss`)); } catch (e) { toast.error(addinErrorMessage(e)); } finally { setRowBusy(null); }
  }

  return (
    <section aria-label={t('title')}>
      <SectionTitle action={<Button size="sm" variant={result ? 'ghost' : 'secondary'} onClick={() => void run()} loading={busy} disabled={!connectionId}><Inbox className="h-3.5 w-3.5" />{result ? t('again') : t('run')}</Button>}>
        {t('title')}
      </SectionTitle>
      <p className="mb-2 text-[12px] text-fg-muted">{t('description')}</p>
      {!connections.isLoading && active.length === 0 && <Notice>{t('noMailbox')}</Notice>}
      {active.length > 1 && (
        <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)} aria-label={t('mailbox')} className="mb-2 h-8 text-xs">
          {active.map((c) => <option key={c.id} value={c.id}>{c.accountEmail}</option>)}
        </Select>
      )}
      {busy && <p className="text-xs text-fg-muted">{t('scanning')}</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {result && !busy && (
        <div className="flex flex-col gap-2">
          <p className="text-[11.5px] text-fg-subtle">{result.items.length ? t('scanned', { count: result.scanned }) : t('nothing')}</p>
          <ul className="flex flex-col gap-2">
            {result.items.map((i) => (
              <li key={i.id} className="rounded-lg border border-border bg-surface p-2.5 text-[12.5px]">
                <p className="truncate font-medium">{i.subject || '(no subject)'}</p>
                <p className="truncate text-[11.5px] text-fg-subtle">{i.from}</p>
                {i.status === 'applied' ? (
                  <p className="mt-1.5 text-positive">
                    {t('applied', { name: i.suggestion.name ?? '' })}{' '}
                    {i.suggestion.kind === 'matter' ? null : <button type="button" className="text-accent hover:underline" onClick={() => openInBrowser(`/vault/${i.suggestion.id}`)}>→</button>}
                  </p>
                ) : i.status === 'dismissed' ? (
                  <p className="mt-1.5 text-fg-subtle">{t('dismissed')}</p>
                ) : (
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    <p className="flex flex-wrap items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 text-accent" />
                      {i.suggestion.kind === 'none' ? <span className="text-fg-muted">{t('noMatch')}</span> : <span>{t('suggestionFor', { name: i.suggestion.name ?? '' })}</span>}
                      {i.suggestion.kind !== 'none' && <Badge tone={CONFIDENCE_TONE[i.confidence]}>{t(`confidence.${i.confidence}`)}</Badge>}
                    </p>
                    {i.reason && <p className="text-[11.5px] text-fg-subtle">{i.reason}</p>}
                    {i.suggestion.kind === 'none' && (
                      <Select value={override[i.id] ?? ''} onChange={(e) => setOverride((o) => ({ ...o, [i.id]: e.target.value }))} aria-label={t('chooseProject')} className="h-8 text-xs">
                        <option value="">{t('chooseProject')}</option>
                        {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </Select>
                    )}
                    <div className="flex gap-1.5">
                      <Button size="sm" loading={rowBusy === i.id} disabled={i.suggestion.kind === 'none' && !override[i.id]} onClick={() => void apply(i)}>{t('apply')}</Button>
                      <Button size="sm" variant="ghost" disabled={rowBusy === i.id} onClick={() => void dismiss(i)}>{t('dismiss')}</Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** One-line project suggestion for the open email, shown above "Save to Vault". `onUse` receives the project id. */
export function ProjectSuggestion({ email, onUse }: { email: AddinEmailInput; onUse(projectId: string): void }) {
  const t = useTranslations('filesP7.outlook');
  const [hit, setHit] = useState<{ projectId: string; name: string } | null>(null);
  useEffect(() => {
    let live = true;
    addinApi.post<{ kind: string; projectId: string | null; name: string | null }>('/outlook-p7/suggest-project', email)
      .then((r) => { if (live && r.kind !== 'none' && r.projectId && r.name) setHit({ projectId: r.projectId, name: r.name }); })
      .catch(() => undefined); // feature off, no matches, or offline: the suggestion is optional
    return () => { live = false; };
  }, [email]);
  if (!hit) return null;
  return (
    <p className="flex items-center gap-1.5 rounded-md bg-accent-soft px-2 py-1.5 text-[12px]">
      <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1">{t('suggested', { name: hit.name })}</span>
      <button type="button" className="shrink-0 font-medium text-accent hover:underline" onClick={() => onUse(hit.projectId)}>{t('use')}</button>
    </p>
  );
}
