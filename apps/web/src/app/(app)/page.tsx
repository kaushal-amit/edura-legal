'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, FolderLock, Languages, LifeBuoy, MessagesSquare, PenLine, ScanLine, Search, Table2 } from 'lucide-react';
import type { SendMessageInput, ThreadDetailDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { threadUrlWithPrompt, usePromptDraft } from '@/lib/assist';
import { useAssistConfig } from '@/lib/assist-p7';
import { useMe, useProjects, useThreads } from '@/lib/hooks';
import { gridsHomeQuery, workflowsQuery } from '@/lib/route-queries';
import { PrefetchLink } from '@/components/common/PrefetchLink';
import { intlLocale } from '@/i18n/format';
import { cn } from '@/lib/utils';
import { Card, Kbd, Skeleton } from '@/components/ui';
import { PromptBox } from '@/components/assist/PromptBox';
import { GuestRedirect } from '@/components/spaces/GuestRedirect';
import { SetupChecklist } from '@/components/activation/SetupChecklist'; // Phase 13 — A1

const STARTER_KEYS = ['summarise', 'compare', 'research', 'memo'] as const;

function greeting(hour: number, t: (key: string) => string): string {
  if (hour < 5) return t('greetingLate');
  if (hour < 12) return t('greetingMorning');
  if (hour < 18) return t('greetingAfternoon');
  return t('greetingEvening');
}

/** "3 hours ago", localised. */
function relative(iso: string, locale: string): string {
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(intlLocale(locale), { numeric: 'auto', style: 'short' });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(Math.round(s), 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 30 * 86_400) return rtf.format(Math.round(s / 86_400), 'day');
  return new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short' }).format(new Date(iso));
}

export default function AssistHome() {
  const t = useTranslations('home');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const queue = usePromptDraft((s) => s.queue);
  // Hour is read on the client only, so server and client markup agree.
  const [hour, setHour] = useState<number | null>(null);
  useEffect(() => setHour(new Date().getHours()), []);

  // A thread is created early only if the user attaches a file before sending.
  const pendingThread = useRef<Promise<string> | null>(null);
  const ensureThread = () => {
    pendingThread.current ??= api.post<ThreadDetailDTO>('/threads', {}).then((t) => t.id).catch((e) => {
      pendingThread.current = null;
      throw e;
    });
    return pendingThread.current;
  };

  async function submit(input: SendMessageInput) {
    const id = await ensureThread();
    pendingThread.current = null;
    void qc.invalidateQueries({ queryKey: ['threads'] });
    router.push(threadUrlWithPrompt(id, input));
  }

  // Guests (external collaborators) never use Assist: nothing is fetched or shown until the role is known.
  const isGuest = me.data?.role === 'guest';
  const workflows = useQuery({ ...workflowsQuery(), enabled: !!me.data && !isGuest });
  const suggested = (workflows.data ?? []).filter((w) => w.published || w.system).slice(0, 6);
  const firstName = me.data?.user.name.trim().split(/\s+/)[0];
  const readOnly = me.data?.role === 'viewer';

  if (!me.data || isGuest) return <GuestRedirect />;

  return (
    <div className="mx-auto flex w-full max-w-[880px] flex-1 flex-col px-4 pb-16 pt-[8vh] sm:px-8 sm:pt-[11vh]">
      <h1 className="text-center font-display text-3xl sm:text-4xl">
        {hour === null ? <span className="invisible">{t('welcome')}</span> : <>{greeting(hour, t)}{firstName ? `, ${firstName}` : ''}</>}
      </h1>
      <p className="mx-auto mt-3 max-w-md text-center text-sm text-fg-muted">{t('tagline')}</p>

      <div className="mt-8 sm:mt-10">
        {readOnly ? (
          <Card className="px-5 py-4 text-center text-ui text-fg-muted">
            {t('viewOnly')}
          </Card>
        ) : (
          <>
            <PromptBox onSubmit={submit} ensureThread={ensureThread} autoFocus />
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {STARTER_KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => queue(t(`starters.${k}.prompt`))}
                  className="inline-flex h-8 items-center rounded-full border border-border bg-surface px-3.5 text-ui text-fg-muted shadow-card transition-colors hover:border-border-strong hover:text-fg"
                >
                  {t(`starters.${k}.label`)}
                </button>
              ))}
            </div>
            <QuickTools canScan={me.data.role !== 'viewer'} />
          </>
        )}
      </div>

      {!readOnly && <SetupChecklist />}

      <ContinueSection />

      {(workflows.isLoading || suggested.length > 0) && (
        <section aria-labelledby="suggested-workflows" className="mt-12">
          <SectionTitle id="suggested-workflows" title={t('suggestedWorkflows')} href="/workflows" linkLabel={t('browseAll')} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {workflows.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-[112px] rounded-lg" />)}
            {suggested.map((w) => (
              <PrefetchLink key={w.id} href={`/workflows/${w.id}`} className="group rounded-lg focus-visible:outline-offset-2">
                <Card interactive className="flex h-full flex-col p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="eyebrow truncate">{w.category}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
                  </div>
                  <div className="mt-2 text-sm font-medium leading-snug text-fg">{w.name}</div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-fg-muted">{w.description}</p>
                </Card>
              </PrefetchLink>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function SectionTitle({ id, title, href, linkLabel }: { id: string; title: string; href?: string; linkLabel?: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4">
      <h2 id={id} className="text-ui font-semibold text-fg">{title}</h2>
      {href && linkLabel && (
        <Link href={href} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg">
          {linkLabel} <ArrowRight className="h-3 w-3" />
        </Link>
      )}
    </div>
  );
}

/** Small entry points under the composer (each hidden when its feature is off). Scan and Translate live here and in Ctrl/Cmd+K. */
function QuickTools({ canScan }: { canScan: boolean }) {
  const t = useTranslations('assistP7.home');
  const tn = useTranslations('nav');
  const f = useAssistConfig().data?.features;
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);
  if (!f) return <div className="mt-5 h-5" />;
  const link = 'inline-flex items-center gap-1.5 rounded text-xs font-medium text-fg-subtle transition-colors hover:text-fg';
  return (
    <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
      {f.global_search && (
        <button type="button" className={link} onClick={() => window.dispatchEvent(new Event('edura:open-search'))}>
          <Search className="h-3.5 w-3.5" /> {t('search')} <Kbd className="max-sm:hidden [@media(pointer:coarse)]:hidden">{mac ? '⌘K' : 'Ctrl K'}</Kbd>
        </button>
      )}
      {f.translate && <Link href="/translate" className={link}><Languages className="h-3.5 w-3.5" /> {t('translate')}</Link>}
      {canScan && <Link href="/scan" className={link}><ScanLine className="h-3.5 w-3.5" /> {tn('scan')}</Link>}
      {f.writing_styles && <Link href="/assist/styles" className={link}><PenLine className="h-3.5 w-3.5" /> {t('styles')}</Link>}
      {f.help && <Link href="/help" className={link}><LifeBuoy className="h-3.5 w-3.5" /> {t('help')}</Link>}
    </div>
  );
}

type Row = { id: string; href: string; title: string; meta: string };

/** "Continue where you left off": the latest threads, Vault projects and review grids. */
function ContinueSection() {
  const t = useTranslations('home');
  const tr = useTranslations();
  const locale = useLocale();
  const threads = useThreads();
  const projects = useProjects();
  const grids = useQuery(gridsHomeQuery('all'));
  const byDate = <T extends { updatedAt: string }>(a: T, b: T) => b.updatedAt.localeCompare(a.updatedAt);

  const columns: { key: string; title: string; icon: typeof FolderLock; href: string; loading: boolean; rows: Row[] }[] = [
    {
      key: 'threads', title: t('recentThreads'), icon: MessagesSquare, href: '/', loading: threads.isLoading,
      rows: (threads.data ?? []).slice().sort(byDate).slice(0, 4).map((x) => ({ id: x.id, href: `/t/${x.id}`, title: x.title || tr('shell.untitledThread'), meta: relative(x.updatedAt, locale) })),
    },
    {
      key: 'projects', title: tr('nav.vault'), icon: FolderLock, href: '/vault', loading: projects.isLoading,
      rows: (projects.data ?? []).slice().sort(byDate).slice(0, 4).map((x) => ({ id: x.id, href: `/vault/${x.id}`, title: x.name, meta: relative(x.updatedAt, locale) })),
    },
    {
      key: 'grids', title: tr('gridP7.nav'), icon: Table2, href: '/grids', loading: grids.isLoading,
      rows: (grids.data ?? []).slice().sort(byDate).slice(0, 4).map((x) => ({
        id: x.id, href: x.projectId ? `/vault/${x.projectId}/grids/${x.id}` : `/grids/${x.id}`, title: x.name, meta: relative(x.updatedAt, locale),
      })),
    },
  ];
  const anything = columns.some((c) => c.loading || c.rows.length > 0);
  if (!anything) return null;

  return (
    <section aria-labelledby="continue" className="mt-14">
      <SectionTitle id="continue" title={t('continue')} />
      <div className="grid gap-3 md:grid-cols-3">
        {columns.map((c) => (
          <Card key={c.key} className="flex min-w-0 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-fg-muted">
                <c.icon className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
                <span className="truncate">{c.title}</span>
              </span>
              {c.key !== 'threads' && (
                <PrefetchLink href={c.href} className="shrink-0 text-2xs font-medium text-fg-subtle transition-colors hover:text-fg">{t('browseAll')}</PrefetchLink>
              )}
            </div>
            <ul className="flex flex-1 flex-col p-1.5">
              {c.loading && [70, 85, 60].map((w) => (
                <li key={w} className="px-2.5 py-2"><Skeleton className="h-3.5" style={{ width: `${w}%` }} /></li>
              ))}
              {!c.loading && c.rows.length === 0 && <li className="px-2.5 py-2 text-xs text-fg-subtle">{t('nothingYet')}</li>}
              {c.rows.map((r) => (
                <li key={r.id}>
                  <PrefetchLink href={r.href} title={r.title} className={cn('flex items-baseline justify-between gap-3 rounded-md px-2.5 py-1.5 text-ui transition-colors hover:bg-surface-2')}>
                    <span className="min-w-0 truncate text-fg">{r.title}</span>
                    <span className="shrink-0 text-2xs tabular-nums text-fg-subtle">{r.meta}</span>
                  </PrefetchLink>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </section>
  );
}
