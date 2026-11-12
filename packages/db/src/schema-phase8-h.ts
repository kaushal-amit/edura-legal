import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Citation } from '@edura/shared';
import { users, workspaces } from './schema.js';
import { matters } from './schema-phase2.js';

// Phase 8 — agent H tables (organisation context, watch gap analysis, playbook interview, matter facts). Every table has `metadata jsonb`.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

export interface OrgContextSection { key: string; title: string; body: string }

/** H1: the workspace's organisation context (one row per workspace): priorities, standard positions, risk appetite, approval thresholds. */
export const organisationContexts = pgTable('organisation_contexts', {
  id: id(),
  workspaceId: wsRef(),
  title: text('title').notNull().default('Organisation context'),
  sections: jsonb('sections').$type<OrgContextSection[]>().notNull().default([]),
  enabled: boolean('enabled').notNull().default(true),
  version: integer('version').notNull().default(1),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('organisation_contexts_ws_uq').on(t.workspaceId)]);

/** Every saved version of the organisation context (the current one is also kept here). */
export const organisationContextVersions = pgTable('organisation_context_versions', {
  id: id(),
  workspaceId: wsRef(),
  version: integer('version').notNull(),
  title: text('title').notNull(),
  sections: jsonb('sections').$type<OrgContextSection[]>().notNull().default([]),
  note: text('note').notNull().default(''),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('organisation_context_versions_uq').on(t.workspaceId, t.version)]);

export interface WatchGapFinding {
  /** 'gap' = our document does not address the point; 'covered' = it does; 'conflict' = it says something different. */
  kind: 'gap' | 'covered' | 'conflict';
  statement: string;
  citations: Citation[];
}

/** H2: gap analysis of one relevant watch match against the workspace's policies and contracts. Stored with the match. */
export const watchGapFindings = pgTable('watch_gap_findings', {
  id: id(),
  workspaceId: wsRef(),
  matchId: uuid('match_id').notNull(),
  profileId: uuid('profile_id').notNull(),
  itemId: uuid('item_id').notNull(),
  status: text('status').$type<'pending' | 'done' | 'failed' | 'skipped'>().notNull().default('pending'),
  summary: text('summary').notNull().default(''),
  findings: jsonb('findings').$type<WatchGapFinding[]>().notNull().default([]),
  projectIds: jsonb('project_ids').$type<string[]>().notNull().default([]),
  error: text('error'),
  ranAt: timestamp('ran_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('watch_gap_findings_match_uq').on(t.matchId), index('watch_gap_findings_item_idx').on(t.itemId)]);

export interface InterviewQuestion { id: string; topic: string; question: string; hint: string }
export interface InterviewAnswer { questionId: string; answer: string }

/** H1: guided-interview state for the playbook builder (structured questions about unwritten positions). */
export const playbookInterviews = pgTable('playbook_interviews', {
  id: id(),
  workspaceId: wsRef(),
  sessionId: uuid('session_id').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  questions: jsonb('questions').$type<InterviewQuestion[]>().notNull().default([]),
  answers: jsonb('answers').$type<InterviewAnswer[]>().notNull().default([]),
  status: text('status').$type<'open' | 'converted'>().notNull().default('open'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('playbook_interviews_session_idx').on(t.sessionId)]);

/** H3: the matter-level fact record. One row per distinct fact accumulated from the matter's chronologies. */
export const matterFacts = pgTable('matter_facts', {
  id: id(),
  workspaceId: wsRef(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  /** Normalised date + description, used to merge the same fact seen in several chronologies. */
  dedupeKey: text('dedupe_key').notNull(),
  dateStart: timestamp('date_start', { withTimezone: true }),
  dateText: text('date_text').notNull().default(''),
  description: text('description').notNull(),
  significance: text('significance').notNull().default('relevant'),
  /** accepted | proposed | rejected, rolled up from the linked chronology facts (accepted wins; rejected only when all are rejected). */
  status: text('status').notNull().default('proposed'),
  /** Chronology facts that back this record. */
  factIds: jsonb('fact_ids').$type<string[]>().notNull().default([]),
  chronologyIds: jsonb('chronology_ids').$type<string[]>().notNull().default([]),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  /** Bumped whenever the content of an accepted fact changes or the fact is rejected: work product built earlier is outdated. */
  changeVersion: integer('change_version').notNull().default(1),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('matter_facts_key_uq').on(t.matterId, t.dedupeKey), index('matter_facts_matter_idx').on(t.matterId)]);

/** Work product (chronology drafts, memos) built on matter facts, and whether it is now outdated. */
export const matterFactDependents = pgTable('matter_fact_dependents', {
  id: id(),
  workspaceId: wsRef(),
  matterId: uuid('matter_id').notNull().references(() => matters.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'chronology_draft' | 'memo' | 'other'>().notNull().default('chronology_draft'),
  resourceType: text('resource_type').notNull().default('chronology'),
  resourceId: uuid('resource_id').notNull(),
  /** Sub-resource (a draft id inside the chronology); empty string when none. */
  subId: text('sub_id').notNull().default(''),
  title: text('title').notNull().default(''),
  /** matter_facts.id -> changeVersion at the time the work product was built. */
  basis: jsonb('basis').$type<Record<string, number>>().notNull().default({}),
  outdated: boolean('outdated').notNull().default(false),
  outdatedReason: text('outdated_reason'),
  outdatedAt: timestamp('outdated_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('matter_fact_dependents_matter_idx').on(t.matterId), uniqueIndex('matter_fact_dependents_res_uq').on(t.resourceId, t.subId)]);
