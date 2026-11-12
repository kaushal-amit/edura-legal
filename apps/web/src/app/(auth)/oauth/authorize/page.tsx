'use client';
// Phase 11 — B2: OAuth consent for MCP clients. The API's /api/oauth/authorize validates the request and sends the
// browser here with the same query string. Signed-out visitors sign in first and come back; then the page shows the
// client, the workspace and what it may do, and posts the decision (the API answers with where to go next).
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Bot, Building2, Check, ShieldCheck, UserRound } from 'lucide-react';
import type { McpConsentDTO, McpConsentResultDTO } from '@edura/shared';
import { ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Notice, Skeleton, Spinner } from '@/components/ui';

const FIELDS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const;

async function readJson<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, typeof body?.message === 'string' ? body.message : res.statusText, body);
  return body as T;
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense fallback={<Skeleton className="h-80" />}>
      <Consent />
    </Suspense>
  );
}

function Consent() {
  const t = useTranslations('mcpServer.consent');
  const params = useSearchParams();
  const request: Record<string, string> = {};
  for (const f of FIELDS) { const v = params.get(f); if (v !== null) request[f] = v; }
  const qs = new URLSearchParams(request).toString();
  const [leaving, setLeaving] = useState<string | null>(null);

  const consent = useQuery({
    queryKey: ['oauth-consent', qs],
    retry: false,
    queryFn: async () => {
      const res = await fetch(`/api/oauth/consent?${qs}`, { credentials: 'include' });
      if (res.status === 401) {
        window.location.assign(`/login?next=${encodeURIComponent(`/oauth/authorize?${qs}`)}`);
        return new Promise<McpConsentDTO>(() => undefined); // keep the skeleton while the browser navigates
      }
      return readJson<McpConsentDTO>(res);
    },
  });

  const decide = useMutation({
    mutationFn: async (approve: boolean) => readJson<McpConsentResultDTO>(await fetch('/api/oauth/consent', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...request, approve }),
    })),
    onSuccess: (r) => { setLeaving(r.redirectTo); window.location.assign(r.redirectTo); },
  });

  if (consent.isLoading) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <span className="sr-only">{t('loading')}</span>
        <Skeleton className="h-10 w-3/4" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (consent.isError || !consent.data) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-[28px] leading-tight tracking-[-0.02em]">{t('errorTitle')}</h1>
        <Notice tone="critical">{errorMessage(consent.error)}</Notice>
        <p className="text-ui leading-relaxed text-fg-muted">{t('errorHint')}</p>
      </div>
    );
  }

  const c = consent.data;
  if (leaving) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center" role="status">
        <Spinner className="h-5 w-5" />
        <p className="text-ui text-fg-muted">{t('redirecting', { client: c.client.name })}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-surface-2">
          {c.client.logoUri
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={c.client.logoUri} alt="" className="h-7 w-7 rounded object-contain" referrerPolicy="no-referrer" />
            : <Bot className="h-5 w-5 text-accent" aria-hidden />}
        </div>
        <h1 className="font-display text-[28px] leading-tight tracking-[-0.02em]">{t('title', { client: c.client.name })}</h1>
        <p className="mt-2 text-ui leading-relaxed text-fg-muted">{t('intro', { client: c.client.name })}</p>
      </div>

      <dl className="divide-y divide-border rounded-lg border border-border bg-surface text-ui">
        <div className="flex items-center gap-3 px-3.5 py-2.5">
          <Building2 className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
          <dt className="w-24 shrink-0 text-xs text-fg-muted">{t('workspace')}</dt>
          <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{c.workspace.name}</dd>
        </div>
        <div className="flex items-center gap-3 px-3.5 py-2.5">
          <UserRound className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
          <dt className="w-24 shrink-0 text-xs text-fg-muted">{t('account')}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{c.user.name} <span className="text-fg-muted">· {c.user.email}</span></dd>
        </div>
      </dl>

      <div>
        <h2 className="text-sm font-semibold">{t('scopesTitle')}</h2>
        <ul className="mt-2 space-y-2">
          {c.scopes.map((s) => (
            <li key={s} className="flex gap-2.5 text-ui leading-relaxed">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden />
              <span>{t(s === 'edura.vault' ? 'scope_vault' : 'scope_assist')}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="flex gap-2.5 rounded-lg bg-surface-sunken px-3.5 py-3 text-xs leading-relaxed text-fg-muted">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
        <p>{t('note', { client: c.client.name })}</p>
      </div>
      {c.previouslyApproved && <Notice tone="info">{t('previously')}</Notice>}
      {decide.isError && <Notice tone="critical">{errorMessage(decide.error)}</Notice>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        <Button variant="secondary" className="sm:flex-1" disabled={decide.isPending} onClick={() => decide.mutate(false)}>{t('deny')}</Button>
        <Button className="sm:flex-1" loading={decide.isPending && decide.variables === true} disabled={decide.isPending} onClick={() => decide.mutate(true)}>
          {t('approve')}
        </Button>
      </div>
      <p className="text-center text-xs text-fg-subtle">{t('redirect', { host: c.client.redirectHost })}</p>
    </div>
  );
}
