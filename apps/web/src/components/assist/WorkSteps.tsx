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
    <div className="mb-2">
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        aria-expanded={expandable ? open : undefined}
        className={cn(
          'inline-flex max-w-full items-center gap-1.5 rounded-md py-1 pl-1 pr-2 text-xs font-medium text-fg-muted',
          expandable ? 'hover:bg-surface-2 hover:text-fg' : 'cursor-default',
        )}
      >
        {active ? <Spinner className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-90')} />}
        <span className="truncate">{summary}</span>
        {active && expandable && <ChevronRight className={cn('h-3 w-3 shrink-0 opacity-60 transition-transform', open && 'rotate-90')} />}
      </button>
      {open && expandable && (
        <ol className="ml-2.5 mt-1 space-y-2 border-l border-border py-1 pl-4">
          {steps.map((s, i) => {
            const Icon = toolIcon(s.tool);
            const pending = active && s.done === false;
            return (
              <li key={s.id ?? i} className="flex gap-2 text-xs">
                <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-fg">
                    <span className="break-words">{s.label}</span>
                    {pending ? <Spinner className="h-3 w-3 shrink-0" /> : <Check className="h-3 w-3 shrink-0 text-positive" />}
                  </div>
                  {s.summary && <div className="mt-0.5 leading-relaxed text-fg-subtle">{s.summary}</div>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
