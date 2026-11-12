'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { AGENT_SCHEDULE_PRESETS, type AgentSchedulePreviewDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Input, Select, Spinner } from '@/components/ui';

const COMMON_ZONES = ['UTC', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney'];

export function browserTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function formatRunTime(iso: string, timeZone: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(iso).toLocaleString();
  }
}

/** Cron helper: presets (daily 8am, weekdays 9am, weekly Monday) or a custom 5-field expression, with a next-run preview. */
export function CronField({ cron, timezone, onChange }: { cron: string; timezone: string; onChange: (v: { cron: string; timezone: string }) => void }) {
  const t = useTranslations('schedules.cron');
  const preset = AGENT_SCHEDULE_PRESETS.find((p) => p.cron === cron.trim())?.id ?? 'custom';
  const [custom, setCustom] = useState(preset === 'custom');
  const q = useDebounced({ cron: cron.trim(), timezone });
  const preview = useQuery({
    queryKey: ['schedule-preview', q.cron, q.timezone],
    queryFn: () => api.get<AgentSchedulePreviewDTO>(`/agent-schedules/preview?cron=${encodeURIComponent(q.cron)}&timezone=${encodeURIComponent(q.timezone)}`),
    enabled: q.cron.length > 0,
    staleTime: 30_000,
  });
  const zones = COMMON_ZONES.includes(timezone) ? COMMON_ZONES : [timezone, ...COMMON_ZONES];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('schedule')}>
        {AGENT_SCHEDULE_PRESETS.map((p) => {
          const active = !custom && preset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => { setCustom(false); onChange({ cron: p.cron, timezone }); }}
              className={cn('h-8 rounded-full border px-3 text-[13px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                active ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:bg-surface-2 hover:text-fg')}
            >
              {t('presets.' + p.id)}
            </button>
          );
        })}
        <button
          type="button"
          role="radio"
          aria-checked={custom || preset === 'custom'}
          onClick={() => setCustom(true)}
          className={cn('h-8 rounded-full border px-3 text-[13px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
            custom || preset === 'custom' ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:bg-surface-2 hover:text-fg')}
        >
          {t('custom')}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_220px]">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="schedule-cron" className="text-xs font-medium text-fg-muted">{t('cronExpression')}</label>
          <Input
            id="schedule-cron"
            value={cron}
            onChange={(e) => { setCustom(true); onChange({ cron: e.target.value, timezone }); }}
            placeholder="0 8 * * 1-5"
            spellCheck={false}
            className="font-mono"
            aria-describedby="schedule-cron-hint"
          />
          <p id="schedule-cron-hint" className="text-xs text-fg-subtle">{t('cronHint')}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="schedule-tz" className="text-xs font-medium text-fg-muted">{t('timeZone')}</label>
          <Select id="schedule-tz" value={timezone} onChange={(e) => onChange({ cron, timezone: e.target.value })}>
            {zones.map((z) => <option key={z} value={z}>{z}</option>)}
          </Select>
        </div>
      </div>

      <div className="rounded-md border border-border bg-surface-2/50 px-3 py-2.5" aria-live="polite">
        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
          <CalendarClock className="h-3.5 w-3.5" /> {t('nextRuns')}
          {preview.isFetching && <Spinner className="h-3 w-3" />}
        </div>
        {preview.data?.valid === false && <p className="text-[13px] text-negative">{preview.data.error}</p>}
        {preview.data?.valid && (
          <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-[13px] sm:grid-cols-2">
            {preview.data.next.map((n) => <li key={n}>{formatRunTime(n, timezone)}</li>)}
          </ul>
        )}
        {!preview.data && !preview.isFetching && <p className="text-[13px] text-fg-subtle">{t('enterSchedule')}</p>}
      </div>
    </div>
  );
}
