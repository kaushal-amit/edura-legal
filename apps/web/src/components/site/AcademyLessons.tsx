'use client';
// Phase 11 - B4: Academy lessons. Completion is kept in this browser; when signed in it is also saved to the account
// (GET/PUT /api/academy/progress, kept in Postgres since Phase 13 — A1; checklist steps link to /academy#<lesson>). Plain fetch: a 401 means "signed out" here, not "redirect to /login".
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Award, Check } from 'lucide-react';
import { PRODUCT_ICON, PRODUCT_SLUGS } from './products';

const LS_KEY = 'edura-academy-progress';
type Done = Record<string, string>;

function readLocal(): Done {
  try { return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') as Done; } catch { return {}; }
}
function writeLocal(d: Done) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch { /* storage blocked */ }
}

export function AcademyLessons() {
  const t = useTranslations('site.academy');
  const tp = useTranslations('site.product');
  const [done, setDone] = useState<Done>({});
  const [signedIn, setSignedIn] = useState(false);
  const [error, setError] = useState(false);
  const [checks, setChecks] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const local = readLocal();
    setDone(local);
    void (async () => {
      try {
        const res = await fetch('/api/academy/progress', { headers: { accept: 'application/json' } });
        if (!res.ok) return;
        const server = ((await res.json()) as { completed: Done }).completed;
        setSignedIn(true);
        const merged = { ...local, ...server };
        setDone(merged);
        // Lessons finished while signed out are saved to the account the first time it is seen.
        await Promise.all(Object.keys(local).filter((id) => !(id in server)).map((id) => fetch(`/api/academy/progress/${id}`, {
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done: true }),
        })));
      } catch { /* signed out or offline: keep local progress */ }
    })();
  }, []);

  const toggle = useCallback(async (id: string, value: boolean) => {
    setError(false);
    const next = { ...done };
    if (value) next[id] = new Date().toISOString(); else delete next[id];
    setDone(next);
    writeLocal(next);
    if (!signedIn) return;
    try {
      const res = await fetch(`/api/academy/progress/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done: value }) });
      if (!res.ok) throw new Error(String(res.status));
    } catch { setError(true); }
  }, [done, signedIn]);

  const count = PRODUCT_SLUGS.filter((s) => done[s]).length;
  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-5">
        <div>
          <div className="text-base font-medium" aria-live="polite">{t('progress', { done: count, total: PRODUCT_SLUGS.length })}</div>
          <div className="text-sm text-fg-muted">{count === PRODUCT_SLUGS.length ? t('allDone') : signedIn ? t('signedIn') : t('signedOut')}</div>
        </div>
        <div className="h-2 w-full max-w-xs overflow-hidden rounded-full bg-surface-3 sm:w-64" role="progressbar" aria-valuemin={0} aria-valuemax={PRODUCT_SLUGS.length} aria-valuenow={count}>
          <div className="h-full bg-accent transition-[width]" style={{ width: `${(count / PRODUCT_SLUGS.length) * 100}%` }} />
        </div>
      </div>
      {error && <p role="alert" className="mb-4 text-sm text-negative">{t('saveFailed')}</p>}
      <ul className="grid gap-4 md:grid-cols-2">
        {PRODUCT_SLUGS.map((s) => {
          const Icon = PRODUCT_ICON[s];
          const finished = Boolean(done[s]);
          return (
            <li key={s} id={s} className="flex scroll-mt-24 flex-col rounded-xl border border-border bg-surface p-6 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Icon className="h-5 w-5 text-accent" aria-hidden />
                  <h2 className="text-base font-semibold">{tp(`${s}.nav`)}</h2>
                </div>
                {finished && <span className="inline-flex items-center gap-1 rounded-full bg-positive-soft px-2.5 py-0.5 text-xs font-medium text-positive"><Award className="h-3.5 w-3.5" aria-hidden />{t('completed')}</span>}
              </div>
              <p className="mt-2 text-sm text-fg-muted">{t(`${s}.summary`)}</p>
              <fieldset className="mt-4 space-y-2">
                <legend className="sr-only">{t('steps')}</legend>
                {(['s1', 's2', 's3'] as const).map((k) => {
                  const key = `${s}-${k}`;
                  return (
                    <label key={k} className="flex cursor-pointer items-start gap-3 text-sm">
                      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]" checked={finished || Boolean(checks[key])}
                        disabled={finished} onChange={(e) => setChecks((c) => ({ ...c, [key]: e.target.checked }))} />
                      <span className={finished || checks[key] ? 'text-fg-subtle line-through' : 'text-fg'}>{t(`${s}.${k}`)}</span>
                    </label>
                  );
                })}
              </fieldset>
              <div className="mt-5">
                {finished ? (
                  <button type="button" onClick={() => void toggle(s, false)} className="text-sm text-fg-muted underline underline-offset-2 hover:text-fg">{t('undo')}</button>
                ) : (
                  <button type="button" onClick={() => void toggle(s, true)}
                    className="inline-flex h-9 items-center gap-2 rounded-md border border-border-strong bg-surface px-3 text-sm font-medium hover:bg-surface-2">
                    <Check className="h-4 w-4" aria-hidden />{t('complete')}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
