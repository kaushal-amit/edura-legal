import type { IntakePriorityLevel, IntakeRequestStatus, IntakeRouteKind } from '@edura/shared';

export type IntakeTone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';

export const STATUS_LABEL: Record<IntakeRequestStatus, string> = {
  new: 'New',
  triage: 'Triage',
  waiting_on_requester: 'Waiting for requester',
  in_progress: 'In progress',
  in_review: 'In review',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const STATUS_TONE: Record<IntakeRequestStatus, IntakeTone> = {
  new: 'accent',
  triage: 'caution',
  waiting_on_requester: 'neutral',
  in_progress: 'accent',
  in_review: 'caution',
  resolved: 'positive',
  closed: 'neutral',
};

export const PRIORITY_LABEL: Record<IntakePriorityLevel, string> = {
  low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent',
};

export const PRIORITY_TONE: Record<IntakePriorityLevel, IntakeTone> = {
  low: 'neutral', normal: 'neutral', high: 'caution', urgent: 'negative',
};

export const ROUTE_LABEL: Record<IntakeRouteKind, string> = {
  lawyer: 'Lawyer',
  agent: 'Agent',
  contract_review: 'Contract review',
};

export const OPEN_STATUS_OPTIONS: IntakeRequestStatus[] = ['new', 'triage', 'waiting_on_requester', 'in_progress', 'in_review', 'closed'];

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function humanSpan(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** "Due in 5h" or "Overdue by 2d". Null when there is no deadline. */
export function slaLabel(slaDueAt: string | null | undefined, breached: boolean, now = Date.now()): string | null {
  if (!slaDueAt) return null;
  const diff = new Date(slaDueAt).getTime() - now;
  return breached ? `Overdue by ${humanSpan(-diff)}` : `Due in ${humanSpan(diff)}`;
}

/** Local date (yyyy-mm-dd) to an ISO timestamp at the end of that day, or null when empty. */
export function dateInputToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(`${v}T17:00:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoToDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Plain-English label for a condition field (used in rule summaries). */
export function conditionFieldLabel(field: string): string {
  switch (field) {
    case 'type': return 'request type';
    case 'priority': return 'priority';
    case 'title': return 'title';
    case 'requester.email': return 'requester email';
    case 'requester.domain': return 'requester domain';
    default: return field.startsWith('answers.') ? `answer "${field.slice('answers.'.length)}"` : field;
  }
}
