'use client';
// Phase 11 — B3: a compact notice where an optional AI service is used (e.g. web search selected as a source): who
// processes the data and where. Dismissible for the session.
import * as React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Globe2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { AiServiceId, AiServiceNoticeDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';

const dismissed = new Set<AiServiceId>();

export function AiServiceNotice({ service, active }: { service: AiServiceId; active: boolean }) {
  const t = useTranslations('p11.services');
  const me = useMe();
  const notices = useQuery({ queryKey: ['ai-service-notices'], queryFn: () => api.get<AiServiceNoticeDTO[]>('/ai-services/notices'), enabled: active, staleTime: 5 * 60_000, retry: false });
  const [hidden, setHidden] = React.useState(dismissed.has(service));
  const n = notices.data?.find((x) => x.id === service);
  if (!active || hidden || !n?.enabled) return null;
  const provider = n.subprocessors.find((s) => !s.startsWith('The ')) ?? t(`items.${service}.subprocessor`);
  return (
    <div role="note" className="mx-3 mb-1.5 flex items-start gap-2 rounded-md border border-border bg-surface-sunken px-2.5 py-1.5 text-xs text-fg-muted">
      <Globe2 className="mt-px h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
      <span className="flex-1">
        {t(`items.${service}.notice`, { provider })}
        {isAdminRole(me.data?.role) && <> <Link href="/settings?tab=ai-services" className="text-accent hover:underline">{t('details')}</Link></>}
      </span>
      <button type="button" aria-label={t('dismiss')} onClick={() => { dismissed.add(service); setHidden(true); }} className="rounded p-0.5 hover:bg-surface-2"><X className="h-3 w-3" /></button>
    </div>
  );
}
