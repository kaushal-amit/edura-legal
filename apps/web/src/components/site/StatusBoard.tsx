'use client';
// Phase 11 - B4: live status. Plain fetch (not the app's api client, which redirects to /login on 401) every 60 s.
import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { intlLocale } from '@/i18n/format';

type State = 'operational' | 'degraded' | 'down';
interface Status {
  checkedAt: string;
  overall: State;
  components: { id: string; state: State; detail: string | null }[];
  uptime: { overall: number | null; days: { date: string; uptime: number | null }[] };
}

const DOT: Record<State, string> = { operational: 'bg-positive', degraded: 'bg-caution', down: 'bg-negative' };
const TEXT: Record<State, string> = { operational: 'text-positive', degraded: 'text-caution', down: 'text-negative' };
const BAR = (u: number | null) => (u === null ? 'bg-surface-3' : u >= 99.9 ? 'bg-positive' : u >= 99 ? 'bg-caution' : 'bg-negative');

export function StatusBoard() {
  const t = useTranslations('site.status');
  const locale = useLocale();
  const [data, setData] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/status', { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as Status);
      setFailed(false);
    } catch { setFailed(true); }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => clearInterval(id);
  }, [load]);

  if (!data) {
    return failed ? (
      <div role="alert" className="rounded-xl border border-border bg-surface p-6">
        <p className="text-base">{t('unreachable')}</p>
        <button type="button" onClick={() => void load()} className="mt-3 rounded-md border border-border-strong bg-surface px-3 py-1.5 text-sm hover:bg-surface-2">{t('retry')}</button>
      </div>
    ) : <div aria-busy="true" aria-label={t('loading')} className="h-[560px] animate-pulse rounded-xl bg-surface-2" />;
  }

  const detailText = (id: string, d: string | null) => {
    if (!d) return null;
    return id === 'sources' ? t('detail.sources', { count: Number(d) }) : t(`detail.${d}` as 'detail.demo-model');
  };
  const dtf = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' });
  const checked = new Intl.DateTimeFormat(intlLocale(locale), { timeStyle: 'short' }).format(new Date(data.checkedAt));

  return (
    <div className="space-y-10">
      <div role="status" className={`flex items-center gap-3 rounded-xl border border-border bg-surface p-5 text-lg font-medium ${TEXT[data.overall]}`}>
        <span className={`h-3 w-3 rounded-full ${DOT[data.overall]}`} aria-hidden />{t(data.overall)}
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
        {data.components.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 p-4 sm:p-5">
            <div className="min-w-0">
              <div className="text-base font-medium">{t(`c.${c.id}` as 'c.api')}</div>
              <div className="text-sm text-fg-muted">{detailText(c.id, c.detail) ?? t(`cd.${c.id}` as 'cd.api')}</div>
            </div>
            <span className={`inline-flex items-center gap-2 text-sm font-medium ${TEXT[c.state]}`}>
              <span className={`h-2.5 w-2.5 rounded-full ${DOT[c.state]}`} aria-hidden />{t(`state.${c.state}`)}
            </span>
          </li>
        ))}
      </ul>
      <section aria-labelledby="uptime-h">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="uptime-h" className="font-display text-xl">{t('uptimeTitle')}</h2>
          {data.uptime.overall !== null && <span className="text-sm text-fg-muted">{t('uptimeValue', { value: data.uptime.overall.toFixed(2) })}</span>}
        </div>
        <div className="mt-4 flex h-12 items-stretch gap-[2px]" role="img" aria-label={t('uptimeTitle')}>
          {data.uptime.days.map((d) => (
            <span key={d.date} className={`min-w-0 flex-1 rounded-[2px] ${BAR(d.uptime)}`}
              title={t('dayTip', { date: dtf.format(new Date(d.date)), value: d.uptime === null ? t('noData') : `${d.uptime}%` })} />
          ))}
        </div>
        <div className="mt-2 flex justify-between text-xs text-fg-subtle"><span>{t('oldest')}</span><span>{t('today')}</span></div>
        <p className="mt-4 text-ui text-fg-subtle">{t('note')}</p>
      </section>
      <p className="text-ui text-fg-subtle">{t('checked', { time: checked })}</p>
    </div>
  );
}
