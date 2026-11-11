'use client';
import * as React from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bot, Building2, CalendarClock, Check, ChevronDown, ShieldCheck } from 'lucide-react';
import type { MatterPersonDTO, MatterStatus, MatterTaskDTO, MatterTaskStatus } from '@edura/shared';
import { MATTER_TASK_STATUSES } from '@edura/shared';
import { Badge, Tooltip } from '@/components/ui';
import { cn } from '@/lib/utils';

type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';

export const TASK_STATUS: Record<MatterTaskStatus, { label: string; tone: Tone; dot: string }> = {
  todo: { label: 'To do', tone: 'neutral', dot: 'bg-border-strong' },
  in_progress: { label: 'In progress', tone: 'accent', dot: 'bg-accent' },
  in_review: { label: 'In review', tone: 'caution', dot: 'bg-caution' },
  done: { label: 'Done', tone: 'positive', dot: 'bg-positive' },
  blocked: { label: 'Blocked', tone: 'negative', dot: 'bg-negative' },
};

export const MATTER_STATUS: Record<MatterStatus, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'positive' },
  on_hold: { label: 'On hold', tone: 'caution' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export function TaskStatusBadge({ status }: { status: MatterTaskStatus }) {
  const s = TASK_STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function MatterStatusBadge({ status }: { status: MatterStatus }) {
  const s = MATTER_STATUS[status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase();
}

export function Avatar({ person, size = 22, className }: { person: Pick<MatterPersonDTO, 'name' | 'email'>; size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.42)) }}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent', className)}
    >
      {initials(person.name || person.email)}
    </span>
  );
}

/** Avatar for user/client assignees, an agent badge for agent tasks. */
export function AssigneeChip({ task, showName = false }: { task: Pick<MatterTaskDTO, 'assigneeType' | 'assignee' | 'workflowName'>; showName?: boolean }) {
  if (task.assigneeType === 'agent') {
    return (
      <Tooltip content={task.workflowName ? `Agent: ${task.workflowName}` : 'Agent task'}>
        <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">
          <Bot className="h-3 w-3" />{showName ? (task.workflowName ?? 'Agent') : 'Agent'}
        </span>
      </Tooltip>
    );
  }
  const label = task.assignee ? `${task.assignee.name}${task.assigneeType === 'client' ? ' (client)' : ''}` : task.assigneeType === 'client' ? 'Client (unassigned)' : 'Unassigned';
  if (!task.assignee) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle">
        {task.assigneeType === 'client' && <Building2 className="h-3 w-3" />}
        {label}
      </span>
    );
  }
  return (
    <Tooltip content={label}>
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Avatar person={task.assignee} className={task.assigneeType === 'client' ? 'bg-caution-soft text-caution' : undefined} />
        {showName && <span className="truncate text-[13px]">{label}</span>}
      </span>
    </Tooltip>
  );
}

export function formatDue(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
}

export function DueChip({ task }: { task: Pick<MatterTaskDTO, 'dueDate' | 'overdue' | 'status'> }) {
  if (!task.dueDate) return null;
  const soon = !task.overdue && task.status !== 'done' && new Date(task.dueDate).getTime() - Date.now() < 2 * 86_400_000;
  return (
    <span className={cn('inline-flex items-center gap-1 text-[11px]', task.overdue ? 'font-medium text-negative' : soon ? 'text-caution' : 'text-fg-subtle')}>
      <CalendarClock className="h-3 w-3" />{formatDue(task.dueDate)}{task.overdue && ' · overdue'}
    </span>
  );
}

export function ReviewChip({ task }: { task: Pick<MatterTaskDTO, 'reviewGate' | 'reviewStatus'> }) {
  if (!task.reviewGate && !task.reviewStatus) return null;
  const label = task.reviewStatus === 'approved' ? 'Approved' : task.reviewStatus === 'changes_requested' ? 'Changes requested' : task.reviewStatus === 'pending' ? 'Awaiting review' : 'Review gate';
  const tone = task.reviewStatus === 'approved' ? 'text-positive' : task.reviewStatus === 'changes_requested' ? 'text-negative' : task.reviewStatus === 'pending' ? 'text-caution' : 'text-fg-subtle';
  return <span className={cn('inline-flex items-center gap-1 text-[11px]', tone)}><ShieldCheck className="h-3 w-3" />{label}</span>;
}

/** Keyboard-accessible status picker (Radix dropdown). */
export function TaskStatusMenu({ task, onChange, disabled, compact }: {
  task: Pick<MatterTaskDTO, 'status' | 'reviewGate' | 'reviewStatus'>; onChange: (s: MatterTaskStatus) => void; disabled?: boolean; compact?: boolean;
}) {
  const s = TASK_STATUS[task.status];
  const gatedDone = (st: MatterTaskStatus) => st === 'done' && task.reviewGate && task.reviewStatus !== 'approved' && task.status !== 'done';
  if (disabled) return <TaskStatusBadge status={task.status} />;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          aria-label={`Status: ${s.label}. Change status`}
          className={cn('inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ring)]', compact && 'px-1.5')}
        >
          <span className={cn('h-1.5 w-1.5 rounded-full', s.dot)} />{s.label}<ChevronDown className="h-3 w-3 text-fg-subtle" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} onClick={(e) => e.stopPropagation()} className="z-50 min-w-44 rounded-[var(--radius)] border border-border bg-surface p-1 shadow-pop">
          {MATTER_TASK_STATUSES.map((st) => (
            <DropdownMenu.Item
              key={st}
              onSelect={() => onChange(st)}
              className="flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface-2"
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', TASK_STATUS[st].dot)} />
              <span className="flex-1">{TASK_STATUS[st].label}</span>
              {gatedDone(st) && <span className="text-[10px] text-fg-subtle">needs review</span>}
              {task.status === st && <Check className="h-3.5 w-3.5 text-accent" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** For gated tasks, "done" means "send for review" until the reviewer approves. */
export function effectiveStatus(task: Pick<MatterTaskDTO, 'status' | 'reviewGate' | 'reviewStatus'>, next: MatterTaskStatus): MatterTaskStatus {
  if (next === 'done' && task.reviewGate && task.reviewStatus !== 'approved' && task.status !== 'done') return 'in_review';
  return next;
}
