import { boolean, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects, users, workspaces } from './schema.js';
import { matters } from './schema-phase2.js';
import { dmsSyncs } from './schema-phase4.js';

// Phase 5 tables. Every table has `metadata jsonb` so modules can keep extra fields without a migration.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });
/** Null = public law shared by every workspace (only public data). */
const wsOptional = () => uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' });

// ───────────────────────── Knowledge graph (agent G) ─────────────────────────

export type KgNodeKind = 'case' | 'act' | 'provision' | 'court' | 'judge' | 'entity' | 'document' | 'contract' | 'matter' | 'concept';
export type KgEdgeKind = 'cites' | 'treats' | 'amends' | 'repeals' | 'implements' | 'interprets' | 'based_on'
  | 'party_to' | 'mentions' | 'about' | 'supersedes';

export const kgNodes = pgTable('kg_nodes', {
  id: id(),
  workspaceId: wsOptional(),
  kind: text('kind').$type<KgNodeKind>().notNull(),
  /** Stable identity, e.g. 'cl:opinion:123', 'celex:32016R0679', 'celex:32016R0679:art46', 'contract:<uuid>'. */
  externalKey: text('external_key').notNull(),
  label: text('label').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex('kg_nodes_key_uq').on(t.workspaceId, t.kind, t.externalKey),
  index('kg_nodes_label_idx').on(t.label),
]);

export const kgEdges = pgTable('kg_edges', {
  id: id(),
  workspaceId: wsOptional(),
  fromId: uuid('from_id').notNull().references(() => kgNodes.id, { onDelete: 'cascade' }),
  toId: uuid('to_id').notNull().references(() => kgNodes.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<KgEdgeKind>().notNull(),
  /** For 'treats' edges: followed | distinguished | criticized | questioned | limited | overruled | cited | unknown. */
  treatment: text('treatment'),
  weight: integer('weight').notNull().default(1),
  /** { passage, source, date, url } — what the edge rests on. */
  evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
  source: text('source').$type<'citator' | 'eurlex' | 'contract' | 'chronology' | 'research' | 'manual'>().notNull(),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('kg_edges_uq').on(t.fromId, t.toId, t.kind),
  index('kg_edges_to_idx').on(t.toId, t.kind),
]);

// ───────────────────────── Quality & evals (agent Q) ─────────────────────────

export type EvalFeature = 'assist' | 'grid' | 'contract_review' | 'chronology' | 'research' | 'agent';

export const evalSets = pgTable('eval_sets', {
  id: id(),
  /** Null = built-in set. */
  workspaceId: wsOptional(),
  feature: text('feature').$type<EvalFeature>().notNull(),
  /** Stable slug, e.g. 'assist-basic'. */
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  version: integer('version').notNull().default(1),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('eval_sets_slug_uq').on(t.workspaceId, t.slug)]);

export const evalCases = pgTable('eval_cases', {
  id: id(),
  setId: uuid('set_id').notNull().references(() => evalSets.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull().default(0),
  input: jsonb('input').$type<Record<string, unknown>>().notNull(),
  /** Expected values, required facts and citations. */
  expected: jsonb('expected').$type<Record<string, unknown>>().notNull().default({}),
  /** Criteria with anchored levels for the judge. */
  rubric: jsonb('rubric').$type<Record<string, unknown>[]>().notNull().default([]),
  /** Documents seeded before the case runs: [{ name, text }]. */
  fixtures: jsonb('fixtures').$type<Record<string, unknown>[]>().notNull().default([]),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('eval_cases_set_idx').on(t.setId, t.ordinal)]);

export const evalRuns = pgTable('eval_runs', {
  id: id(),
  workspaceId: wsRef(),
  setId: uuid('set_id').notNull().references(() => evalSets.id, { onDelete: 'cascade' }),
  startedBy: uuid('started_by').references(() => users.id, { onDelete: 'set null' }),
  status: text('status').$type<'queued' | 'running' | 'batch_pending' | 'done' | 'failed' | 'cancelled'>().notNull().default('queued'),
  mode: text('mode').$type<'live' | 'batch'>().notNull().default('live'),
  /** Models per tier used for the run, and the judge model. */
  models: jsonb('models').$type<Record<string, unknown>>().notNull().default({}),
  /** Aggregates: { cases, passed, metrics: { name: value }, regressions: [...] }. */
  totals: jsonb('totals').$type<Record<string, unknown>>().notNull().default({}),
  estimateUsd: numeric('estimate_usd', { precision: 12, scale: 4 }),
  costUsd: numeric('cost_usd', { precision: 12, scale: 4 }),
  error: text('error'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('eval_runs_ws_idx').on(t.workspaceId, t.createdAt)]);

export const evalResults = pgTable('eval_results', {
  id: id(),
  runId: uuid('run_id').notNull().references(() => evalRuns.id, { onDelete: 'cascade' }),
  caseId: uuid('case_id').notNull().references(() => evalCases.id, { onDelete: 'cascade' }),
  output: jsonb('output').$type<Record<string, unknown>>().notNull().default({}),
  /** { metricName: number | boolean } plus rubric scores. */
  scores: jsonb('scores').$type<Record<string, unknown>>().notNull().default({}),
  /** { rationale, model, cached, cacheKey } */
  judge: jsonb('judge').$type<Record<string, unknown>>().notNull().default({}),
  passed: boolean('passed'),
  durationMs: integer('duration_ms'),
  costUsd: numeric('cost_usd', { precision: 12, scale: 4 }),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('eval_results_run_idx').on(t.runId)]);

// ───────────────────────── Live sync, Teams, mailboxes (agent L) ─────────────────────────

export const dmsWatches = pgTable('dms_watches', {
  id: id(),
  syncId: uuid('sync_id').notNull().references(() => dmsSyncs.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'google_drive' | 'sharepoint'>().notNull(),
  /** Drive channel id or Graph subscription id. */
  externalId: text('external_id').notNull(),
  /** Drive resourceId (needed to stop a channel). */
  resourceId: text('resource_id'),
  /** sha256 of the channel token / clientState. */
  secretHash: text('secret_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  status: text('status').$type<'active' | 'expired' | 'stopped' | 'error'>().notNull().default('active'),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('dms_watches_ext_uq').on(t.provider, t.externalId), index('dms_watches_expiry_idx').on(t.expiresAt)]);

export const teamsInstallations = pgTable('teams_installations', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  tenantId: text('tenant_id').notNull(),
  botAppId: text('bot_app_id').notNull(),
  /** Encrypted with the workspace data key. */
  botSecretEnc: text('bot_secret_enc').notNull(),
  actingUserId: uuid('acting_user_id').references(() => users.id, { onDelete: 'set null' }),
  defaultProjectIds: jsonb('default_project_ids').$type<string[]>().notNull().default([]),
  enabled: boolean('enabled').notNull().default(true),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('teams_bot_uq').on(t.botAppId, t.tenantId)]);

export const mailboxConnections = pgTable('mailbox_connections', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'gmail' | 'outlook'>().notNull(),
  accountEmail: text('account_email').notNull().default(''),
  tokensEnc: text('tokens_enc').notNull(),
  /** Push state: Gmail historyId + expiration, or Graph subscription id + expiry. */
  watch: jsonb('watch').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<'active' | 'expired' | 'revoked' | 'error'>().notNull().default('active'),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('mailbox_connections_user_idx').on(t.workspaceId, t.userId)]);

export const mailFilings = pgTable('mail_filings', {
  id: id(),
  connectionId: uuid('connection_id').notNull().references(() => mailboxConnections.id, { onDelete: 'cascade' }),
  messageId: text('message_id').notNull(),
  threadId: text('thread_id'),
  subject: text('subject').notNull().default(''),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  fileIds: jsonb('file_ids').$type<string[]>().notNull().default([]),
  filedBy: uuid('filed_by').references(() => users.id, { onDelete: 'set null' }),
  status: text('status').$type<'queued' | 'filed' | 'failed'>().notNull().default('queued'),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('mail_filings_connection_idx').on(t.connectionId)]);

// ───────────────────────── Enterprise hardening (agent S) ─────────────────────────

export const workspaceKeys = pgTable('workspace_keys', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'local' | 'vault_transit' | 'aws_kms' | 'azure_kv'>().notNull().default('local'),
  /** Key name / ARN / key URL at the provider. */
  keyRef: text('key_ref').notNull().default(''),
  /** Provider connection settings (address, token, region…), encrypted with the master key. */
  configEnc: text('config_enc'),
  /** The workspace data key wrapped by the customer key (the provider's ciphertext). */
  wrappedByCustomerKey: text('wrapped_by_customer_key'),
  status: text('status').$type<'active' | 'revoked' | 'error'>().notNull().default('active'),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  rotatedAt: timestamp('rotated_at', { withTimezone: true }),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const dlpPolicies = pgTable('dlp_policies', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  mode: text('mode').$type<'off' | 'warn' | 'redact' | 'block'>().notNull().default('off'),
  detectors: jsonb('detectors').$type<string[]>().notNull().default([]),
  /** Custom detectors: [{ name, pattern }]. */
  customPatterns: jsonb('custom_patterns').$type<Record<string, unknown>[]>().notNull().default([]),
  /** Where the policy applies: { prompts, uploads, exports }. */
  scope: jsonb('scope').$type<Record<string, boolean>>().notNull().default({ prompts: true, uploads: false, exports: false }),
  allowList: jsonb('allow_list').$type<string[]>().notNull().default([]),
  metadata: meta(),
  updatedAt: updatedAt(),
});

export const siemDestinations = pgTable('siem_destinations', {
  id: id(),
  workspaceId: wsRef(),
  kind: text('kind').$type<'webhook' | 'splunk_hec' | 'datadog' | 'sentinel'>().notNull(),
  name: text('name').notNull().default(''),
  endpoint: text('endpoint').notNull(),
  secretEnc: text('secret_enc'),
  /** Last exported audit event (createdAt ISO + id) for resumable shipping. */
  cursor: jsonb('cursor').$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean('enabled').notNull().default(true),
  status: text('status').$type<'ok' | 'error' | 'idle'>().notNull().default('idle'),
  lastError: text('last_error'),
  lastShippedAt: timestamp('last_shipped_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('siem_ws_idx').on(t.workspaceId)]);

export const usageLimits = pgTable('usage_limits', {
  id: id(),
  workspaceId: wsRef(),
  scope: text('scope').$type<'workspace' | 'user' | 'feature'>().notNull(),
  /** User id or feature name for the 'user' / 'feature' scopes. */
  subject: text('subject'),
  period: text('period').$type<'day' | 'month'>().notNull().default('month'),
  maxTokens: integer('max_tokens'),
  maxCostUsd: numeric('max_cost_usd', { precision: 12, scale: 4 }),
  action: text('action').$type<'warn' | 'block'>().notNull().default('block'),
  enabled: boolean('enabled').notNull().default(true),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('usage_limits_ws_idx').on(t.workspaceId)]);
