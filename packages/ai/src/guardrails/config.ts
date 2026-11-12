// Phase 11 — B5: guardrail configurations (workspace defaults, per custom agent, per workflow) and what a run applies.
import { and, eq, getDb, guardrailPolicies } from '@edura/db';
import { GuardrailConfigSchema, type GuardrailConfig, type GuardrailTargetType } from '@edura/shared';
import { mergeGuardrails, type EffectiveGuardrails } from './engine.js';

export const targetKeyOf = (type: GuardrailTargetType, id: string | null): string => (type === 'workspace' ? 'workspace' : id ?? '');

export type GuardrailPolicyRow = typeof guardrailPolicies.$inferSelect;

export async function guardrailPolicyRow(workspaceId: string, type: GuardrailTargetType, id: string | null): Promise<GuardrailPolicyRow | null> {
  const [row] = await getDb().select().from(guardrailPolicies)
    .where(and(eq(guardrailPolicies.workspaceId, workspaceId), eq(guardrailPolicies.targetType, type), eq(guardrailPolicies.targetKey, targetKeyOf(type, id)))).limit(1);
  return row ?? null;
}

/** A stored configuration, normalised through the schema (null when none or unreadable). */
export function parseGuardrailConfig(raw: unknown): GuardrailConfig | null {
  const p = GuardrailConfigSchema.safeParse(raw);
  return p.success ? p.data : null;
}

export async function loadGuardrailConfig(workspaceId: string, type: GuardrailTargetType, id: string | null): Promise<GuardrailConfig | null> {
  const row = await guardrailPolicyRow(workspaceId, type, id);
  return row ? parseGuardrailConfig(row.config) : null;
}

export async function saveGuardrailConfig(a: {
  workspaceId: string; type: GuardrailTargetType; id: string | null; config: GuardrailConfig; userId: string;
}): Promise<GuardrailPolicyRow> {
  const key = targetKeyOf(a.type, a.id);
  const [row] = await getDb().insert(guardrailPolicies).values({
    workspaceId: a.workspaceId, targetType: a.type, targetId: a.type === 'workspace' ? null : a.id, targetKey: key, config: a.config, updatedBy: a.userId,
  }).onConflictDoUpdate({
    target: [guardrailPolicies.workspaceId, guardrailPolicies.targetType, guardrailPolicies.targetKey],
    set: { config: a.config, updatedBy: a.userId, updatedAt: new Date() },
  }).returning();
  return row!;
}

/** The guardrails a run of this custom agent / workflow applies. Ad-hoc agent runs (no target) apply none. */
export async function effectiveGuardrails(workspaceId: string, target: { type: 'custom_agent' | 'workflow'; id: string } | null): Promise<EffectiveGuardrails> {
  if (!target) return { scope: 'deliverable', validators: [] };
  const [defaults, own] = await Promise.all([
    loadGuardrailConfig(workspaceId, 'workspace', null),
    loadGuardrailConfig(workspaceId, target.type, target.id),
  ]);
  return mergeGuardrails(defaults, own);
}
