'use client';
// Phase 13 — L1: on the public intake portal, a link to Ask Legal when the workspace has it switched on (sign-in needed).
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { MessageCircleQuestion } from 'lucide-react';
import { api } from '@/lib/api';

export function AskLegalPortalLink({ slug }: { slug: string }) {
  const t = useTranslations('askLegal.portalLink');
  const info = useQuery({
    queryKey: ['ask-legal', 'public', slug],
    queryFn: () => api.get<{ enabled: boolean; title: string }>(`/ask-legal/public/${encodeURIComponent(slug)}`),
    retry: false, refetchOnWindowFocus: false,
  });
  if (!info.data?.enabled) return null;
  return (
    <Link href="/ask" className="mt-5 flex items-center gap-3 rounded-lg border border-border bg-surface-raised p-3 text-ui transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
      <MessageCircleQuestion className="h-5 w-5 shrink-0 text-accent" aria-hidden />
      <span className="min-w-0">
        <span className="block font-medium">{t('title', { name: info.data.title })}</span>
        <span className="block text-xs text-fg-muted">{t('body')}</span>
      </span>
    </Link>
  );
}
