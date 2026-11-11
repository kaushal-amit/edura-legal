import { describe, expect, it } from 'vitest';
import { intakeDeadline } from '../src/handlers/intake.js';

describe('intake deadline (pure)', () => {
  const created = new Date('2026-03-02T09:00:00Z');

  it('uses the explicit due date when one is set', () => {
    const due = new Date('2026-03-03T17:00:00Z');
    expect(intakeDeadline({ dueAt: due, createdAt: created }, 48)?.toISOString()).toBe(due.toISOString());
  });

  it('adds the type SLA to the creation time when no due date is set', () => {
    expect(intakeDeadline({ dueAt: null, createdAt: created }, 24)?.toISOString()).toBe('2026-03-03T09:00:00.000Z');
  });

  it('has no deadline without a due date or an SLA', () => {
    expect(intakeDeadline({ dueAt: null, createdAt: created }, null)).toBeNull();
    expect(intakeDeadline({ dueAt: null, createdAt: created }, 0)).toBeNull();
  });
});
