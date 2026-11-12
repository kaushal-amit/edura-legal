'use client';
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { GripVertical, Plus } from 'lucide-react';
import type { MatterDetailDTO, MatterTaskDTO, MatterTaskStatus } from '@edura/shared';
import { MATTER_TASK_STATUSES } from '@edura/shared';
import { RunStatusBadge } from '@/components/agents/status';
import { Button, Input } from '@/components/ui';
import { cn } from '@/lib/utils';
import { AssigneeChip, DueChip, ReviewChip, TASK_STATUS, TaskStatusMenu, effectiveStatus } from './meta';

export type BoardView = 'phase' | 'status';

interface Column { id: string; title: string; tasks: MatterTaskDTO[]; phaseId?: string | null; status?: MatterTaskStatus }

export function MatterBoard({ matter, view, onOpenTask, onStatus, onMovePhase, onQuickAdd }: {
  matter: MatterDetailDTO;
  view: BoardView;
  onOpenTask: (id: string) => void;
  onStatus: (task: MatterTaskDTO, status: MatterTaskStatus) => void;
  onMovePhase: (task: MatterTaskDTO, phaseId: string | null) => void;
  onQuickAdd: (title: string, col: { phaseId?: string | null; status?: MatterTaskStatus }) => Promise<unknown>;
}) {
  const tm = useTranslations('matters.board');
  const tmeta = useTranslations('matters.meta');
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [overCol, setOverCol] = React.useState<string | null>(null);

  const columns: Column[] = React.useMemo(() => {
    if (view === 'status') {
      return MATTER_TASK_STATUSES.map((s) => ({ id: 's:' + s, title: tmeta(`taskStatus.${TASK_STATUS[s].key}`), status: s, tasks: matter.tasks.filter((t) => t.status === s) }));
    }
    const cols: Column[] = matter.phases.map((p) => ({ id: 'p:' + p.id, title: p.title, phaseId: p.id, tasks: matter.tasks.filter((t) => t.phaseId === p.id) }));
    const loose = matter.tasks.filter((t) => !t.phaseId || !matter.phases.some((p) => p.id === t.phaseId));
    if (loose.length) cols.push({ id: 'p:none', title: tm('noPhase'), phaseId: null, tasks: loose });
    return cols;
  }, [matter, view, tm, tmeta]);

  const dragged = dragId ? matter.tasks.find((t) => t.id === dragId) : undefined;
  const canDrop = (col: Column) => !!dragged && (view === 'status' ? dragged.canUpdateStatus : dragged.canEdit);

  const drop = (col: Column) => {
    const t = dragged;
    setDragId(null); setOverCol(null);
    if (!t || !canDrop(col)) return;
    if (view === 'status' && col.status && col.status !== t.status) onStatus(t, effectiveStatus(t, col.status));
    if (view === 'phase' && col.phaseId !== undefined && col.phaseId !== t.phaseId) onMovePhase(t, col.phaseId);
  };

  return (
    <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-8 pb-6 pt-4" role="list" aria-label={tm('boardAria')}>
      {columns.map((col) => (
        <section
          key={col.id}
          role="listitem"
          aria-label={col.title}
          onDragOver={(e) => { if (canDrop(col)) { e.preventDefault(); setOverCol(col.id); } }}
          onDragLeave={() => setOverCol((c) => (c === col.id ? null : c))}
          onDrop={(e) => { e.preventDefault(); drop(col); }}
          className={cn(
            'flex w-[280px] min-w-[260px] shrink-0 flex-col rounded-lg border border-border bg-surface-2/60 transition-colors',
            overCol === col.id && 'border-accent bg-accent-soft/40',
          )}
        >
          <header className="flex items-center justify-between gap-2 px-3 pb-2 pt-3">
            <h3 className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
              {col.status && <span className={cn('h-2 w-2 rounded-full', TASK_STATUS[col.status].dot)} />}
              <span className="truncate">{col.title}</span>
            </h3>
            <span className="rounded-full bg-surface-3 px-1.5 text-[11px] text-fg-muted">{col.tasks.length}</span>
          </header>
          <ul className="flex min-h-[60px] flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
            {col.tasks.map((t) => (
              <li key={t.id}>
                <TaskCard
                  task={t}
                  showPhase={view === 'status' ? matter.phases.find((p) => p.id === t.phaseId)?.title : undefined}
                  dragging={dragId === t.id}
                  onDragStart={() => setDragId(t.id)}
                  onDragEnd={() => { setDragId(null); setOverCol(null); }}
                  onOpen={() => onOpenTask(t.id)}
                  onStatus={(s) => onStatus(t, effectiveStatus(t, s))}
                />
              </li>
            ))}
          </ul>
          {matter.canEdit && <QuickAdd onAdd={(title) => onQuickAdd(title, view === 'status' ? { status: col.status } : { phaseId: col.phaseId ?? null })} />}
        </section>
      ))}
    </div>
  );
}

function TaskCard({ task, showPhase, dragging, onDragStart, onDragEnd, onOpen, onStatus }: {
  task: MatterTaskDTO; showPhase?: string; dragging: boolean;
  onDragStart: () => void; onDragEnd: () => void; onOpen: () => void; onStatus: (s: MatterTaskStatus) => void;
}) {
  const tm = useTranslations('matters.board');
  const draggable = task.canUpdateStatus || task.canEdit;
  return (
    <div
      draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', task.id); onDragStart(); }}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      tabIndex={0}
      role="button"
      aria-label={tm('openTask', { title: task.title })}
      className={cn(
        'group cursor-pointer rounded-md border border-border bg-surface p-2.5 shadow-card transition-colors hover:border-border-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ring)]',
        dragging && 'opacity-50',
        task.status === 'done' && 'opacity-75',
      )}
    >
      <div className="flex items-start gap-1.5">
        {draggable && <GripVertical aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle opacity-0 group-hover:opacity-100" />}
        <p className={cn('min-w-0 flex-1 text-[13px] leading-snug', task.status === 'done' && 'line-through decoration-fg-subtle')}>{task.title}</p>
        <AssigneeChip task={task} />
      </div>
      {showPhase && <p className="mt-1 truncate text-[11px] text-fg-subtle">{showPhase}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <TaskStatusMenu task={task} disabled={!task.canUpdateStatus} onChange={onStatus} compact />
        {task.agentRunStatus && <RunStatusBadge status={task.agentRunStatus} />}
        <ReviewChip task={task} />
        <DueChip task={task} />
      </div>
    </div>
  );
}

function QuickAdd({ onAdd }: { onAdd: (title: string) => Promise<unknown> }) {
  const tm = useTranslations('matters.board');
  const tc = useTranslations('common');
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mx-2 mb-2 flex items-center gap-1.5 rounded px-2 py-1.5 text-[12px] text-fg-muted hover:bg-surface-3 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ring)]">
        <Plus className="h-3.5 w-3.5" />{tm('addTask')}
      </button>
    );
  }
  const submit = async () => {
    if (!title.trim()) { setOpen(false); return; }
    setBusy(true);
    try { await onAdd(title.trim()); setTitle(''); } finally { setBusy(false); }
  };
  return (
    <form className="flex flex-col gap-1.5 px-2 pb-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tm('taskTitle')} aria-label={tm('newTaskTitle')} className="h-8 text-[13px]"
        onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); setTitle(''); } }} maxLength={300} />
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => { setOpen(false); setTitle(''); }}>{tc('cancel')}</Button>
        <Button type="submit" size="sm" loading={busy} disabled={!title.trim()}>{tm('add')}</Button>
      </div>
    </form>
  );
}
