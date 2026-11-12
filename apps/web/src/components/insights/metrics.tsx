'use client';
import type { ReactNode } from 'react';
import { Card } from '@/components/ui';
import { cn } from '@/lib/utils';

/** A metric card: eyebrow label, a large tabular number, and a quiet hint or delta line. Shared by Insights and Quality. */
export function MetricCard({ label, value, hint, title, delta, deltaTone, className }: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  /** Exact value shown on hover when `value` is abbreviated. */
  title?: string;
  /** Subtle change indicator, e.g. "+4.2%". */
  delta?: ReactNode;
  deltaTone?: 'positive' | 'negative' | 'neutral';
  className?: string;
}) {
  return (
    <Card className={cn('flex min-w-0 flex-col px-4 py-3.5', className)}>
      <div className="eyebrow truncate">{label}</div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="truncate text-3xl font-medium leading-none tracking-tight tabular-nums text-fg" title={title}>{value}</span>
        {delta != null && (
          <span className={cn('text-xs font-medium tabular-nums', deltaTone === 'positive' ? 'text-positive' : deltaTone === 'negative' ? 'text-negative' : 'text-fg-subtle')}>{delta}</span>
        )}
      </div>
      {hint != null && <div className="mt-2 truncate text-xs text-fg-subtle">{hint}</div>}
    </Card>
  );
}

/** Section heading used above dashboard blocks. */
export function SectionTitle({ id, children, actions, className }: { id?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-2', className)}>
      <h2 id={id} className="font-display text-lg leading-tight">{children}</h2>
      {actions}
    </div>
  );
}
