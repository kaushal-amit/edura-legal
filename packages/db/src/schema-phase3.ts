import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Citation } from '@edura/shared';
import { agentRuns, files, projects, users, workflows, workspaces } from './schema.js';
import { contracts, matters, playbooks } from './schema-phase2.js';

// Phase 3 tables. Every table has `metadata jsonb` so modules can keep extra fields without a migration.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

// ───────────────────────── Facts & Chronologies (Chronology agent) ─────────────────────────

export type ChronologyStatus = 'idle' | 'extracting' | 'analyzing' | 'ready' | 'failed';
export type DatePrecision = 'day' | 'month' | 'year' | 'unknown';
export type FactSignificance = 'key' | 'relevant' | 'background';
export type FactStatus = 'proposed' | 'accepted' | 'rejected';
export type EntityKind = 'person' | 'organization' | 'place' | 'document' | 'other';
export type InconsistencyKind = 'conflict' | 'date_mismatch' | 'gap' | 'challenge';

export const chronologies = pgTable('chronologies', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Case theory / whose side we are on: steers significance and inconsistency checks. */
  perspective: text('perspective').notNull().default(''),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  /** Vault project whose files are the record (files can also be added one by one). */
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  status: text('status').$type<ChronologyStatus>().notNull().default('idle'),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('chronologies_ws_idx').on(t.workspaceId)]);

/** Files that make up a chronology's record, and their extraction state. */
export const chronologySources = pgTable('chronology_sources', {
  chronologyId: uuid('chronology_id').notNull().references(() => chronologies.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  status: text('status').$type<'pending' | 'extracting' | 'done' | 'failed'>().notNull().default('pending'),
  factCount: integer('fact_count').notNull().default(0),
  error: text('error'),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.chronologyId, t.fileId] })]);

export const facts = pgTable('facts', {
  id: id(),
  chronologyId: uuid('chronology_id').notNull().references(() => chronologies.id, { onDelete: 'cascade' }),
  /** Start of the event, for sorting. Null when undated. */
  dateStart: timestamp('date_start', { withTimezone: true }),
  datePrecision: text('date_precision').$type<DatePrecision>().notNull().default('unknown'),
  /** The date as the source states it ("early March 2024", "the following Monday"). */
  dateText: text('date_text').notNull().default(''),
  description: text('description').notNull(),
  significance: text('significance').$type<FactSignificance>().notNull().default('relevant'),
  status: text('status').$type<FactStatus>().notNull().default('proposed'),
  origin: text('origin').$type<'ai' | 'manual'>().notNull().default('ai'),
  /** Primary source file (null for manual facts without a source). */
  sourceFileId: uuid('source_file_id').references(() => files.id, { onDelete: 'set null' }),
  /** Exact source passages (same Citation shape as Assist; quote is an exact substring of the file text). */
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  editedBy: uuid('edited_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('facts_chronology_idx').on(t.chronologyId, t.dateStart)]);

export const entities = pgTable('entities', {
  id: id(),
  chronologyId: uuid('chronology_id').notNull().references(() => chronologies.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').$type<EntityKind>().notNull().default('other'),
  /** Role in the matter ("CFO of the claimant", "the supplier"). */
  description: text('description').notNull().default(''),
  aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('entities_chronology_idx').on(t.chronologyId)]);

export const factEntities = pgTable('fact_entities', {
  factId: uuid('fact_id').notNull().references(() => facts.id, { onDelete: 'cascade' }),
  entityId: uuid('entity_id').notNull().references(() => entities.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.factId, t.entityId] })]);

export const chronologyIssues = pgTable('chronology_issues', {
  id: id(),
  chronologyId: uuid('chronology_id').notNull().references(() => chronologies.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  metadata: meta(),
  createdAt: createdAt(),
});

export const factIssues = pgTable('fact_issues', {
  factId: uuid('fact_id').notNull().references(() => facts.id, { onDelete: 'cascade' }),
  issueId: uuid('issue_id').notNull().references(() => chronologyIssues.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.factId, t.issueId] })]);

export const inconsistencies = pgTable('inconsistencies', {
  id: id(),
  chronologyId: uuid('chronology_id').notNull().references(() => chronologies.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<InconsistencyKind>().notNull(),
  factIds: jsonb('fact_ids').$type<string[]>().notNull().default([]),
  explanation: text('explanation').notNull(),
  status: text('status').$type<'open' | 'resolved' | 'dismissed'>().notNull().default('open'),
  resolvedBy: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('inconsistencies_chronology_idx').on(t.chronologyId)]);

// ───────────────────────── Intake (Intake agent) ─────────────────────────

export type IntakeStatus = 'new' | 'triage' | 'waiting_on_requester' | 'in_progress' | 'in_review' | 'resolved' | 'closed';
export type IntakePriority = 'low' | 'normal' | 'high' | 'urgent';
export type IntakeChannel = 'portal' | 'web' | 'email' | 'api';

export interface IntakeField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'file' | 'checkbox';
  required: boolean;
  options?: string[];
  help?: string;
}

/** Where a request type goes once triaged. */
export interface IntakeRoute {
  kind: 'lawyer' | 'agent' | 'contract_review';
  /** kind 'agent': the approved workflow to run. */
  workflowId?: string | null;
  /** kind 'contract_review': the playbook the attached contract is reviewed against. */
  playbookId?: string | null;
  /** Run the agent / review without waiting for a lawyer to start it. */
  autoRun?: boolean;
}

export interface IntakeCondition { field: string; op: 'equals' | 'not_equals' | 'contains' | 'gt' | 'lt' | 'in'; value: unknown }
export interface IntakeRuleAction {
  assigneeId?: string | null;
  reviewerId?: string | null;
  priority?: IntakePriority;
  route?: IntakeRoute;
  /** Escalate: mark urgent and notify these users. */
  escalateTo?: string[];
}

/** Public request portal for business users without a seat (one per workspace). */
export const intakePortals = pgTable('intake_portals', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  slug: text('slug').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  title: text('title').notNull().default('Request help from Legal'),
  intro: text('intro').notNull().default(''),
  /** Optional: only these email domains may submit through the portal (empty = any). */
  allowedDomains: jsonb('allowed_domains').$type<string[]>().notNull().default([]),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('intake_portals_slug_uq').on(t.slug)]);

export const intakeRequestTypes = pgTable('intake_request_types', {
  id: id(),
  workspaceId: wsRef(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  fields: jsonb('fields').$type<IntakeField[]>().notNull().default([]),
  /** Offered on the public portal. */
  public: boolean('public').notNull().default(true),
  route: jsonb('route').$type<IntakeRoute>().notNull().default({ kind: 'lawyer' }),
  defaultAssigneeId: uuid('default_assignee_id').references(() => users.id, { onDelete: 'set null' }),
  defaultReviewerId: uuid('default_reviewer_id').references(() => users.id, { onDelete: 'set null' }),
  /** Target turnaround; requests past it are escalated by the intake tick. */
  slaHours: integer('sla_hours'),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('intake_types_ws_idx').on(t.workspaceId)]);

/** Routing rules, evaluated in priority order (lowest first); the first match wins. */
export const intakeRules = pgTable('intake_rules', {
  id: id(),
  workspaceId: wsRef(),
  /** Null = applies to every request type. */
  typeId: uuid('type_id').references(() => intakeRequestTypes.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  priority: integer('priority').notNull().default(100),
  conditions: jsonb('conditions').$type<IntakeCondition[]>().notNull().default([]),
  action: jsonb('action').$type<IntakeRuleAction>().notNull().default({}),
  active: boolean('active').notNull().default(true),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('intake_rules_ws_idx').on(t.workspaceId, t.priority)]);

export const intakeRequests = pgTable('intake_requests', {
  id: id(),
  workspaceId: wsRef(),
  /** Human reference, unique per workspace ("REQ-0042"). */
  reference: text('reference').notNull(),
  typeId: uuid('type_id').references(() => intakeRequestTypes.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  /** Answers to the type's fields, keyed by field key. */
  answers: jsonb('answers').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<IntakeStatus>().notNull().default('new'),
  priority: text('priority').$type<IntakePriority>().notNull().default('normal'),
  channel: text('channel').$type<IntakeChannel>().notNull().default('web'),
  /** Set when a workspace member submitted; null for portal requesters without a seat. */
  requesterUserId: uuid('requester_user_id').references(() => users.id, { onDelete: 'set null' }),
  requesterName: text('requester_name').notNull().default(''),
  requesterEmail: text('requester_email').notNull().default(''),
  /** sha256 of the requester's private status-link token (portal requests). */
  accessTokenHash: text('access_token_hash'),
  assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
  reviewerId: uuid('reviewer_id').references(() => users.id, { onDelete: 'set null' }),
  dueAt: timestamp('due_at', { withTimezone: true }),
  /** AI triage output: summary, suggested type, missing details, risk notes. */
  triage: jsonb('triage').$type<Record<string, unknown>>(),
  workflowId: uuid('workflow_id').references(() => workflows.id, { onDelete: 'set null' }),
  agentRunId: uuid('agent_run_id').references(() => agentRuns.id, { onDelete: 'set null' }),
  contractId: uuid('contract_id').references(() => contracts.id, { onDelete: 'set null' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  playbookId: uuid('playbook_id').references(() => playbooks.id, { onDelete: 'set null' }),
  /** Final answer sent to the requester. */
  resolution: text('resolution'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index('intake_requests_ws_idx').on(t.workspaceId, t.status),
  index('intake_requests_assignee_idx').on(t.assigneeId),
  uniqueIndex('intake_requests_ref_uq').on(t.workspaceId, t.reference),
  // Portal status links look requests up by the sha256 of their token.
  index('intake_requests_token_idx').on(t.accessTokenHash),
]);

export const intakeMessages = pgTable('intake_messages', {
  id: id(),
  requestId: uuid('request_id').notNull().references(() => intakeRequests.id, { onDelete: 'cascade' }),
  authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
  authorName: text('author_name').notNull().default(''),
  /** Written by the requester (portal or member requester). */
  fromRequester: boolean('from_requester').notNull().default(false),
  /** Internal note: never shown to the requester. */
  internal: boolean('internal').notNull().default(false),
  /** Written by the intake agent (missing-detail questions, status updates). */
  fromAgent: boolean('from_agent').notNull().default(false),
  body: text('body').notNull(),
  fileIds: jsonb('file_ids').$type<string[]>().notNull().default([]),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('intake_messages_request_idx').on(t.requestId, t.createdAt)]);

