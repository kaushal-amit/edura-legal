import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Citation } from '@edura/shared';
import { files, projects, threads, users, workspaces } from './schema.js';
import { contracts, playbookRules, playbooks } from './schema-phase2.js';

// Phase 4 tables. Every table has `metadata jsonb` so modules can keep extra fields without a migration.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

// ───────────────────────── Research & citator (agent R) ─────────────────────────

export type ResearchStatus = 'planning' | 'awaiting_approval' | 'running' | 'done' | 'failed' | 'cancelled';

export const researchRuns = pgTable('research_runs', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  threadId: uuid('thread_id').references(() => threads.id, { onDelete: 'set null' }),
  question: text('question').notNull(),
  jurisdictions: jsonb('jurisdictions').$type<string[]>().notNull().default([]),
  sources: jsonb('sources').$type<string[]>().notNull().default([]),
  projectIds: jsonb('project_ids').$type<string[]>().notNull().default([]),
  status: text('status').$type<ResearchStatus>().notNull().default('planning'),
  /** Plan steps (sub-questions and searches per source), editable before approval. */
  plan: jsonb('plan').$type<Record<string, unknown>[]>().notNull().default([]),
  report: text('report'),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('research_runs_ws_idx').on(t.workspaceId, t.userId)]);

export type CaseTreatment = 'followed' | 'distinguished' | 'criticized' | 'questioned' | 'limited' | 'overruled' | 'cited' | 'unknown';

/** Cache of AI-classified treatment: how one opinion (citing) treats another (cited). Not workspace data. */
export const caseTreatments = pgTable('case_treatments', {
  citedOpinionId: text('cited_opinion_id').notNull(),
  citingOpinionId: text('citing_opinion_id').notNull(),
  treatment: text('treatment').$type<CaseTreatment>().notNull(),
  /** The citing passage the classification rests on. */
  evidence: text('evidence').notNull().default(''),
  citingCaseName: text('citing_case_name').notNull().default(''),
  citingCourt: text('citing_court').notNull().default(''),
  citingDate: text('citing_date'),
  citingUrl: text('citing_url').notNull().default(''),
  model: text('model').notNull().default(''),
  metadata: meta(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.citedOpinionId, t.citingOpinionId] })]);

export const citeChecks = pgTable('cite_checks', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sourceKind: text('source_kind').$type<'message' | 'file' | 'text' | 'research'>().notNull(),
  sourceId: text('source_id'),
  title: text('title').notNull().default(''),
  status: text('status').$type<'queued' | 'running' | 'done' | 'failed'>().notNull().default('queued'),
  /** Per citation: text, span, resolved opinion, flag, treatment counts, evidence. */
  results: jsonb('results').$type<Record<string, unknown>[]>().notNull().default([]),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('cite_checks_ws_idx').on(t.workspaceId, t.userId)]);

// ───────────────────────── Agent Builder (agent B) ─────────────────────────

export type AgentShareLevel = 'run' | 'view' | 'edit' | 'full';

export const customAgents = pgTable('custom_agents', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  /** @-mention handle, unique per workspace ("nda-review"). */
  handle: text('handle').notNull(),
  description: text('description').notNull().default(''),
  instructions: text('instructions').notNull().default(''),
  /** Input fields (same shape as Intake fields). */
  inputs: jsonb('inputs').$type<Record<string, unknown>[]>().notNull().default([]),
  /** { projectIds, fileIds, sources, playbookIds } */
  knowledge: jsonb('knowledge').$type<Record<string, unknown>>().notNull().default({}),
  /** Markdown outline of the deliverable. */
  outputTemplate: text('output_template').notNull().default(''),
  /** { requiredInputs: string[], confirmBefore: string[] } */
  nudges: jsonb('nudges').$type<Record<string, unknown>>().notNull().default({}),
  /** { enabled, maxWorkers, splitBy: 'document' | 'none' } */
  parallel: jsonb('parallel').$type<Record<string, unknown>>().notNull().default({}),
  visibility: text('visibility').$type<'private' | 'shared' | 'published'>().notNull().default('private'),
  publishStatus: text('publish_status').$type<'draft' | 'pending' | 'approved' | 'rejected'>().notNull().default('draft'),
  version: integer('version').notNull().default(1),
  /** Earlier versions: [{version, savedAt, savedBy, snapshot}] (newest last, capped by the module). */
  history: jsonb('history').$type<Record<string, unknown>[]>().notNull().default([]),
  archived: boolean('archived').notNull().default(false),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('custom_agents_ws_idx').on(t.workspaceId), uniqueIndex('custom_agents_handle_uq').on(t.workspaceId, t.handle)]);

export const customAgentShares = pgTable('custom_agent_shares', {
  agentId: uuid('agent_id').notNull().references(() => customAgents.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  level: text('level').$type<AgentShareLevel>().notNull().default('run'),
  grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.agentId, t.userId] })]);

// ───────────────────────── Precedent bank (agent C) ─────────────────────────

export const precedentPositions = pgTable('precedent_positions', {
  id: id(),
  workspaceId: wsRef(),
  contractId: uuid('contract_id').notNull().references(() => contracts.id, { onDelete: 'cascade' }),
  playbookRuleId: uuid('playbook_rule_id').references(() => playbookRules.id, { onDelete: 'set null' }),
  /** Clause topic ("Limitation of liability"). */
  topic: text('topic').notNull(),
  positionSummary: text('position_summary').notNull(),
  /** Comparable values, e.g. { capMonths: 12 } or { noticeDays: 30, governingLaw: 'New York' }. */
  normalized: jsonb('normalized').$type<Record<string, unknown>>().notNull().default({}),
  clauseText: text('clause_text').notNull().default(''),
  counterparty: text('counterparty').notNull().default(''),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  sourceFileId: uuid('source_file_id').references(() => files.id, { onDelete: 'set null' }),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('precedent_positions_ws_idx').on(t.workspaceId, t.topic), index('precedent_positions_rule_idx').on(t.playbookRuleId)]);

export const playbookRecommendations = pgTable('playbook_recommendations', {
  id: id(),
  workspaceId: wsRef(),
  playbookId: uuid('playbook_id').notNull().references(() => playbooks.id, { onDelete: 'cascade' }),
  ruleId: uuid('rule_id').references(() => playbookRules.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'relax_standard' | 'add_fallback' | 'tighten'>().notNull(),
  title: text('title').notNull(),
  rationale: text('rationale').notNull(),
  /** Proposed new text for the rule (standard position or fallback). */
  proposal: text('proposal').notNull().default(''),
  evidence: jsonb('evidence').$type<string[]>().notNull().default([]),
  status: text('status').$type<'open' | 'accepted' | 'dismissed'>().notNull().default('open'),
  decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('playbook_recs_ws_idx').on(t.workspaceId, t.status)]);

// ───────────────────────── Channels & DMS (agent X) ─────────────────────────

export const channelInboxes = pgTable('channel_inboxes', {
  id: id(),
  workspaceId: wsRef(),
  kind: text('kind').$type<'email'>().notNull().default('email'),
  /** Opaque routing token used in the inbound address / webhook path. */
  token: text('token').notNull(),
  /** sha256 of the webhook secret (basic-auth password or HMAC key id). */
  secretHash: text('secret_hash').notNull(),
  target: text('target').$type<'intake' | 'matters'>().notNull().default('intake'),
  enabled: boolean('enabled').notNull().default(true),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('channel_inboxes_token_uq').on(t.token)]);

export const outboundMessages = pgTable('outbound_messages', {
  id: id(),
  workspaceId: wsRef(),
  channel: text('channel').$type<'email' | 'slack'>().notNull(),
  to: text('to').notNull(),
  subject: text('subject').notNull().default(''),
  body: text('body').notNull(),
  /** Message-ID (email) or thread_ts (Slack) that replies are matched against. */
  threadKey: text('thread_key'),
  status: text('status').$type<'queued' | 'sent' | 'failed' | 'logged'>().notNull().default('queued'),
  providerId: text('provider_id'),
  error: text('error'),
  /** What it is about, e.g. { intakeRequestId } or { taskId }. */
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('outbound_ws_idx').on(t.workspaceId, t.createdAt), index('outbound_thread_idx').on(t.threadKey)]);

export const slackInstallations = pgTable('slack_installations', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  teamId: text('team_id').notNull(),
  /** Encrypted with the workspace data key. */
  botTokenEnc: text('bot_token_enc').notNull(),
  signingSecretEnc: text('signing_secret_enc').notNull(),
  defaultProjectIds: jsonb('default_project_ids').$type<string[]>().notNull().default([]),
  /** Edura user the bot acts as (its access applies to answers). */
  actingUserId: uuid('acting_user_id').references(() => users.id, { onDelete: 'set null' }),
  enabled: boolean('enabled').notNull().default(true),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('slack_team_uq').on(t.teamId)]);

export type DmsProvider = 'google_drive' | 'sharepoint';

export const dmsConnections = pgTable('dms_connections', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<DmsProvider>().notNull(),
  accountEmail: text('account_email').notNull().default(''),
  /** Encrypted OAuth tokens (access, refresh, expiry). */
  tokensEnc: text('tokens_enc').notNull(),
  status: text('status').$type<'active' | 'expired' | 'revoked' | 'error'>().notNull().default('active'),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('dms_connections_ws_idx').on(t.workspaceId)]);

export const dmsSyncs = pgTable('dms_syncs', {
  id: id(),
  connectionId: uuid('connection_id').notNull().references(() => dmsConnections.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  remoteFolderId: text('remote_folder_id').notNull(),
  remotePath: text('remote_path').notNull().default(''),
  /** Drive start page token or Graph delta link. */
  cursor: text('cursor'),
  schedule: text('schedule').$type<'hourly' | 'daily' | 'manual'>().notNull().default('daily'),
  status: text('status').$type<'idle' | 'syncing' | 'error'>().notNull().default('idle'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('dms_syncs_connection_idx').on(t.connectionId)]);

export const dmsItems = pgTable('dms_items', {
  syncId: uuid('sync_id').notNull().references(() => dmsSyncs.id, { onDelete: 'cascade' }),
  remoteId: text('remote_id').notNull(),
  fileId: uuid('file_id').references(() => files.id, { onDelete: 'set null' }),
  etag: text('etag').notNull().default(''),
  remotePath: text('remote_path').notNull().default(''),
  webUrl: text('web_url').notNull().default(''),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.syncId, t.remoteId] })]);
