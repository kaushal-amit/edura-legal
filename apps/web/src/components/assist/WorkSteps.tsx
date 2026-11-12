'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronRight, FileSearch, FileText, Globe, ListChecks, Wrench } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui';

export interface WorkStep { id?: string; tool: string; label: string; summary?: string; count?: number; done?: boolean }

function toolIcon(tool: string) {
  if (tool.includes('search_source') || tool.includes('web')) return Globe;
  if (tool.includes('search')) return FileSearch;
  if (tool.includes('read')) return FileText;
  if (tool.includes('plan')) return ListChecks;
  return Wrench;
}

/** Collapsible record of the retrieval and tool steps behind an answer. */
export function WorkSteps({ steps, status, active }: { steps: WorkStep[]; status?: string | null; active?: boolean }) {
  const t = useTranslations('assist');
  const [open, setOpen] = useState(false);
  if (steps.length === 0 && !(active && status)) return null;
  const expandable = steps.length > 0;
  const summary = active
    ? status ?? steps[steps.length - 1]?.label ?? t('working')
    : t('workSteps', { count: steps.length });

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        aria-expanded={expandable ? open : undefined}
        className={cn(
          '-ml-1.5 inline-flex h-7 max-w-full items-center gap-1.5 rounded-md pl-1.5 pr-2 text-xs font-medium text-fg-subtle transition-colors duration-150',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
          expandable ? 'hover:bg-surface-2 hover:text-fg' : 'cursor-default',
          active && 'text-fg-muted',
        )}
      >
        {active ? <Spinner className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-90')} />}
        <span className="truncate">{summary}</span>
        {active && expandable && <ChevronRight className={cn('h-3 w-3 shrink-0 text-fg-subtle transition-transform', open && 'rotate-90')} />}
      </button>
      {open && expandable && (
        <ol className="anim-fade-in mt-1.5 space-y-2.5 rounded-lg border border-border bg-surface-raised px-3.5 py-3">
          {steps.map((s, i) => {
            const Icon = toolIcon(s.tool);
            const pending = active && s.done === false;
            return (
              <li key={s.id ?? i} className="flex gap-2.5 text-xs">
                <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 font-medium text-fg">
                    <span className="break-words">{s.label}</span>
                    {pending ? <Spinner className="h-3 w-3 shrink-0" /> : <Check className="h-3 w-3 shrink-0 text-positive" aria-hidden />}
                  </div>
                  {s.summary && <div className="mt-0.5 leading-relaxed text-fg-muted">{s.summary}</div>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
