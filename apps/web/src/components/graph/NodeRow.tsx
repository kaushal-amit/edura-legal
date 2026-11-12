'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { GraphNodeDTO } from '@edura/shared';
import { Badge } from '@/components/ui';
import { KIND_ICON, useKindLabel } from './shared';

/** One search result: a list row, to sit inside a divided Card. */
export function NodeRow({ n }: { n: GraphNodeDTO }) {
  const Icon = KIND_ICON[n.kind];
  const kindLabel = useKindLabel();
  const t = useTranslations('graph.home');
  return (
    <Link href={`/graph/${n.id}`} className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-2 text-fg-muted"><Icon className="h-3.5 w-3.5" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-ui font-medium leading-snug text-fg">{n.label}</div>
        {n.subtitle && <div className="mt-0.5 truncate text-xs text-fg-muted">{n.subtitle}</div>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Badge variant="outline">{kindLabel(n)}</Badge>
        {!n.public && <Badge variant="dot" tone="accent">{t('workspace')}</Badge>}
      </div>
    </Link>
  );
}
