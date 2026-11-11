'use client';
import Link from 'next/link';
import type { GraphNodeDTO } from '@edura/shared';
import { Badge, Card } from '@/components/ui';
import { KIND_ICON, kindLabel } from './shared';

export function NodeRow({ n }: { n: GraphNodeDTO }) {
  const Icon = KIND_ICON[n.kind];
  return (
    <Link href={`/graph/${n.id}`} className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
      <Card className="flex items-start gap-3 p-3 transition-colors hover:bg-surface-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-sm font-medium leading-snug">{n.label}</div>
          {n.subtitle && <div className="mt-0.5 truncate text-xs text-fg-muted">{n.subtitle}</div>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge>{kindLabel(n)}</Badge>
          {!n.public && <Badge tone="accent">Workspace</Badge>}
        </div>
      </Card>
    </Link>
  );
}
