// Phase 3 — Intake: routing rules. Pure functions (no I/O), unit tested.
import type { IntakeConditionOp, IntakePriorityLevel, IntakeRouteDTO } from '@edura/shared';

export interface IntakeRuleCondition { field: string; op: IntakeConditionOp; value: unknown }

export interface IntakeRuleAction {
  assigneeId?: string | null;
  reviewerId?: string | null;
  priority?: IntakePriorityLevel;
  route?: Partial<IntakeRouteDTO> & { kind: IntakeRouteDTO['kind'] };
  escalateTo?: string[];
}

/** A stored rule, as read from intake_rules. */
export interface IntakeRuleInput {
  id: string;
  typeId: string | null;
  name: string;
  priority: number;
  conditions: IntakeRuleCondition[];
  action: IntakeRuleAction;
  active: boolean;
}

/** The request facts a rule can test. */
export interface IntakeRuleRequest {
  typeId: string | null;
  title: string;
  priority: string;
  answers: Record<string, unknown>;
  requesterEmail: string;
}

export interface IntakeRuleMatch<R extends IntakeRuleInput = IntakeRuleInput> {
  rule: R;
  action: IntakeRuleAction;
}

function resolveField(req: IntakeRuleRequest, field: string): unknown {
  if (field === 'type') return req.typeId ?? undefined;
  if (field === 'priority') return req.priority;
  if (field === 'title') return req.title;
  if (field === 'requester.email') return req.requesterEmail.toLowerCase();
  if (field === 'requester.domain') {
    const at = req.requesterEmail.lastIndexOf('@');
    return at >= 0 ? req.requesterEmail.slice(at + 1).toLowerCase() : undefined;
  }
  if (field.startsWith('answers.')) return req.answers[field.slice('answers.'.length)];
  return undefined;
}

function norm(v: unknown): unknown {
  if (typeof v === 'string') return v.trim().toLowerCase();
  return v;
}

function equalsValue(actual: unknown, expected: unknown): boolean {
  if (actual === undefined || actual === null) return false;
  if (Array.isArray(actual)) return actual.some((a) => norm(a) === norm(expected));
  return norm(actual) === norm(expected);
}

/** True when one condition holds for the request. Missing values never satisfy a positive test. */
export function intakeConditionHolds(req: IntakeRuleRequest, c: IntakeRuleCondition): boolean {
  const actual = resolveField(req, c.field);
  switch (c.op) {
    case 'equals':
      return equalsValue(actual, c.value);
    case 'not_equals':
      return !equalsValue(actual, c.value);
    case 'contains': {
      const needle = String(c.value ?? '').trim().toLowerCase();
      if (!needle) return false;
      if (Array.isArray(actual)) return actual.some((a) => String(a).toLowerCase() === needle);
      if (actual === undefined || actual === null) return false;
      return String(actual).toLowerCase().includes(needle);
    }
    case 'gt':
    case 'lt': {
      const a = Number(actual);
      const b = Number(c.value);
      if (actual === undefined || actual === null || actual === '' || !Number.isFinite(a) || !Number.isFinite(b)) return false;
      return c.op === 'gt' ? a > b : a < b;
    }
    case 'in': {
      if (!Array.isArray(c.value) || actual === undefined || actual === null) return false;
      return c.value.some((v) => norm(v) === norm(actual));
    }
    default:
      return false;
  }
}

/**
 * The first active rule (lowest priority number first, then name) that applies to the request's type
 * (or to every type) and whose conditions all hold. Returns null when no rule matches.
 */
export function evaluateIntakeRules<R extends IntakeRuleInput>(req: IntakeRuleRequest, rules: R[]): IntakeRuleMatch<R> | null {
  const applicable = rules
    .filter((r) => r.active && (r.typeId === null || r.typeId === req.typeId))
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  for (const rule of applicable) {
    if (rule.conditions.every((c) => intakeConditionHolds(req, c))) return { rule, action: rule.action ?? {} };
  }
  return null;
}
