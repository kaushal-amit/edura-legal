'use client';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

export type DiffPart = { kind: 'same' | 'del' | 'ins'; text: string };

const MAX_TOKENS = 1500;

/** Word-level diff (LCS over words and whitespace). Falls back to delete-all/insert-all for huge inputs. */
export function wordDiff(a: string, b: string): DiffPart[] {
  const A = a.split(/(\s+)/).filter(Boolean);
  const B = b.split(/(\s+)/).filter(Boolean);
  if (A.length > MAX_TOKENS || B.length > MAX_TOKENS) return [{ kind: 'del', text: a }, { kind: 'ins', text: b }];
  const n = A.length; const m = B.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const out: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text; else out.push({ kind, text });
  };
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { push('same', A[i]!); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push('del', A[i++]!);
    else push('ins', B[j++]!);
  }
  while (i < n) push('del', A[i++]!);
  while (j < m) push('ins', B[j++]!);
  // Whitespace-only "same" runs between changes read better folded into the change.
  return out;
}

/** Tracked-changes style view: deletions struck in red, insertions underlined in green. */
export function RedlineDiff({ original, revised, className }: { original: string | null; revised: string; className?: string }) {
  const t = useTranslations('contracts.redline');
  const parts = useMemo(() => (original ? wordDiff(original, revised) : [{ kind: 'ins' as const, text: revised }]), [original, revised]);
  return (
    <div className={cn('whitespace-pre-wrap rounded-md border border-border bg-surface px-4 py-3 font-serif text-[15px] leading-7 text-fg shadow-card', className)}>
      {parts.map((p, i) =>
        p.kind === 'same' ? <span key={i}>{p.text}</span>
          : p.kind === 'del'
            ? <del key={i} className="rounded-sm bg-negative-soft px-px text-negative decoration-negative/70 decoration-1" aria-label={t('deleted', { text: p.text })}>{p.text}</del>
            : <ins key={i} className="rounded-sm bg-positive-soft px-px text-positive no-underline [text-decoration-line:underline] decoration-positive/60 decoration-1 underline-offset-[3px]" aria-label={t('inserted', { text: p.text })}>{p.text}</ins>,
      )}
    </div>
  );
}
