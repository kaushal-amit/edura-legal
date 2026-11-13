import { date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { AdoptionDailyMetrics, FeedbackFeature, FeedbackRating, FeedbackReason, FeedbackResourceType, ValueAssumptions } from '@edura/shared';
import { users, workspaces } from './schema.js';
import { evalCases } from './schema-phase5.js';

// Phase 13 — V: answer feedback, per-workspace value assumptions and the adoption rollup.
// Dev SQL: packages/db/dev/phase13-v.sql (the lead folds it into a migration).

const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const ts = (name: string) => timestamp(name, { withTimezone: true });
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/**
 * One thumbs up / down per person and resource (an Assist answer, a review-grid cell, a contract finding, a research
 * report, an agent output). Keeps references and model / prompt-version metadata only, never a copy of the prompt.
 */
export const answerFeedback = pgTable('answer_feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: wsRef(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  resourceType: text('resource_type').$type<FeedbackResourceType>().notNull(),
  resourceId: uuid('resource_id').notNull(),
  /** Container of the resource (thread, grid, contract, research run, agent run), for links and per-container reads. */
  scopeId: uuid('scope_id'),
  feature: text('feature').$type<FeedbackFeature>().notNull(),
  rating: text('rating').$type<FeedbackRating>().notNull(),
  reasons: jsonb('reasons').$type<FeedbackReason[]>().notNull().default([]),
  comment: text('comment').notNull().default(''),
  model: text('model'),
  /** Short hash of the prompt or rule that produced the output (e.g. 'grid_column:3f2a9c1b'), not the text. */
  promptVersion: text('prompt_version'),
  /** Small facts about the output when rated: citation counts, output kind, column / rule ids, contract version. */
  context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
  evalCaseId: uuid('eval_case_id').references(() => evalCases.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('answer_feedback_uq').on(t.resourceType, t.resourceId, t.userId),
  index('answer_feedback_ws_idx').on(t.workspaceId, t.createdAt),
  index('answer_feedback_scope_idx').on(t.scopeId, t.userId),
]);

/** Per-workspace value-realisation assumptions (minutes per activity, rates). No row = documented defaults. */
export const valueAssumptions = pgTable('value_assumptions', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  settings: jsonb('settings').$type<ValueAssumptions>().notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Rollup: one row per person and active day (feature actions and model calls, and the features used). */
export const adoptionUserDays = pgTable('adoption_user_days', {
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  day: date('day', { mode: 'string' }).notNull(),
  actions: integer('actions').notNull().default(0),
  llmCalls: integer('llm_calls').notNull().default(0),
  features: jsonb('features').$type<string[]>().notNull().default([]),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.day] }), index('adoption_user_days_day_idx').on(t.workspaceId, t.day)]);

/** Rollup: the first time each person reached an activation milestone (funnel steps and `activation.*` events). */
export const adoptionMilestones = pgTable('adoption_milestones', {
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  milestone: text('milestone').notNull(),
  reachedAt: ts('reached_at').notNull(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.milestone] })]);

/** Rollup: workspace metrics per day (active users, seats, intake SLA, findings, citations, feedback). */
export const adoptionDaily = pgTable('adoption_daily', {
  workspaceId: wsRef(),
  day: date('day', { mode: 'string' }).notNull(),
  metrics: jsonb('metrics').$type<AdoptionDailyMetrics>().notNull(),
  computedAt: ts('computed_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.day] })]);
