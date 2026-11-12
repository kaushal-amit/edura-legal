import { boolean, index, integer, jsonb, pgTable, real, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type {
  GuardrailCheckResult, GuardrailConfig, GuardrailOutcome, GuardrailStatus, GuardrailTargetType, SandboxSideEffectDTO,
  SimulationCase, SimulationJudgeDTO, SimulationResultStatus, SimulationRunStatus, SimulationTargetType, SimulationVersionSummaryDTO,
} from '@edura/shared';
import { agentRuns, users, workspaces } from './schema.js';

// Phase 11 — B5: agent guardrails (policies and per-step check results), agent simulation (test sets, runs, results).
// Dev SQL: packages/db/dev/phase11-g.sql (the lead folds it into a migration).

const ts = (name: string) => timestamp(name, { withTimezone: true });
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/**
 * Guardrail configuration: the workspace defaults (target_type 'workspace', target_key 'workspace') or one custom agent /
 * workflow (target_key = its id). One row per target.
 */
export const guardrailPolicies = pgTable('guardrail_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  targetType: text('target_type').$type<GuardrailTargetType>().notNull(),
  targetId: uuid('target_id'),
  targetKey: text('target_key').notNull(),
  config: jsonb('config').$type<GuardrailConfig>().notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('guardrail_policies_uq').on(t.workspaceId, t.targetType, t.targetKey)]);

/** One evaluation of a step's output (each attempt of a retried step is its own row). */
export const guardrailChecks = pgTable('guardrail_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  runId: uuid('run_id').notNull().references(() => agentRuns.id, { onDelete: 'cascade' }),
  planStepId: text('plan_step_id'),
  stepTitle: text('step_title').notNull().default(''),
  attempt: integer('attempt').notNull().default(1),
  status: text('status').$type<GuardrailStatus>().notNull(),
  outcome: text('outcome').$type<GuardrailOutcome>().notNull(),
  results: jsonb('results').$type<GuardrailCheckResult[]>().notNull().default([]),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('guardrail_checks_run_idx').on(t.runId, t.createdAt),
  index('guardrail_checks_ws_idx').on(t.workspaceId, t.createdAt),
]);

/** A simulation test set for one custom agent or workflow. */
export const agentTestSets = pgTable('agent_test_sets', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  targetType: text('target_type').$type<SimulationTargetType>().notNull(),
  targetId: uuid('target_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  cases: jsonb('cases').$type<SimulationCase[]>().notNull().default([]),
  passScore: integer('pass_score').notNull().default(3),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('agent_test_sets_target_idx').on(t.workspaceId, t.targetType, t.targetId)]);

/** One simulation: every case of a test set against one or two versions, run in a sandbox on the worker. */
export const simulationRuns = pgTable('simulation_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  testSetId: uuid('test_set_id').notNull().references(() => agentTestSets.id, { onDelete: 'cascade' }),
  targetType: text('target_type').$type<SimulationTargetType>().notNull(),
  targetId: uuid('target_id').notNull(),
  versions: jsonb('versions').$type<number[]>().notNull().default([]),
  /** The test set as it was when the run started. */
  cases: jsonb('cases').$type<SimulationCase[]>().notNull().default([]),
  passScore: integer('pass_score').notNull().default(3),
  /** Per version: the run context (the agent's knowledge filtered to what the person who started it can read). */
  contexts: jsonb('contexts').$type<Record<string, { sources: string[]; projectIds: string[]; fileIds: string[] }>>().notNull().default({}),
  status: text('status').$type<SimulationRunStatus>().notNull().default('queued'),
  summary: jsonb('summary').$type<{ versions: SimulationVersionSummaryDTO[]; credits: number; costUsd: number }>().notNull().default({ versions: [], credits: 0, costUsd: 0 }),
  error: text('error'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
}, (t) => [
  index('simulation_runs_set_idx').on(t.testSetId, t.createdAt),
  index('simulation_runs_status_idx').on(t.status, t.createdAt),
]);

export const simulationResults = pgTable('simulation_results', {
  id: uuid('id').primaryKey().defaultRandom(),
  simulationRunId: uuid('simulation_run_id').notNull().references(() => simulationRuns.id, { onDelete: 'cascade' }),
  caseId: text('case_id').notNull(),
  caseName: text('case_name').notNull().default(''),
  version: integer('version').notNull(),
  status: text('status').$type<SimulationResultStatus>().notNull().default('pending'),
  agentRunId: uuid('agent_run_id').references(() => agentRuns.id, { onDelete: 'set null' }),
  passed: boolean('passed'),
  score: real('score'),
  guardrailStatus: text('guardrail_status').notNull().default('none'),
  guardrails: jsonb('guardrails').$type<GuardrailCheckResult[]>().notNull().default([]),
  judge: jsonb('judge').$type<SimulationJudgeDTO | null>(),
  sideEffects: jsonb('side_effects').$type<SandboxSideEffectDTO[]>().notNull().default([]),
  outputExcerpt: text('output_excerpt').notNull().default(''),
  credits: real('credits').notNull().default(0),
  durationMs: integer('duration_ms'),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('simulation_results_uq').on(t.simulationRunId, t.caseId, t.version)]);
