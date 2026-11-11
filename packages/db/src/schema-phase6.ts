import { boolean, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects, users, workspaces } from './schema.js';
import { matters } from './schema-phase2.js';

// Phase 6 tables (see docs/07-phase6-contracts.md). Every table has `metadata jsonb`.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

// ───────────────────────── Public API & webhooks (agent P) ─────────────────────────

export const apiKeys = pgTable('api_keys', {
  id: id(),
  workspaceId: wsRef(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  /** Public lookup id shown in lists, e.g. `edk_live_ab12cd34`; the full key is `<prefix>_<secret>`. */
  prefix: text('prefix').notNull(),
  /** sha256 (hex) of the full key. The key itself is shown once and never stored. */
  secretHash: text('secret_hash').notNull(),
  scopes: text('scopes').array().notNull().default([]),
  rateLimitPerMinute: integer('rate_limit_per_minute').notNull().default(120),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('api_keys_prefix_uq').on(t.prefix),
  index('api_keys_ws_idx').on(t.workspaceId),
]);

export type WebhookEndpointStatus = 'active' | 'failing' | 'disabled';
export const webhookEndpoints = pgTable('webhook_endpoints', {
  id: id(),
  workspaceId: wsRef(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  url: text('url').notNull(),
  description: text('description').notNull().default(''),
  /** The `whsec_…` signing secret, encrypted with the workspace data key. */
  secretEnc: bytea('secret_enc').notNull(),
  /** Event types delivered (`*` = all). */
  events: text('events').array().notNull().default([]),
  enabled: boolean('enabled').notNull().default(true),
  status: text('status').$type<WebhookEndpointStatus>().notNull().default('active'),
  failureCount: integer('failure_count').notNull().default(0),
  lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('webhook_endpoints_ws_idx').on(t.workspaceId)]);

export const domainEvents = pgTable('domain_events', {
  id: id(),
  workspaceId: wsRef(),
  type: text('type').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: text('resource_id').notNull(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  index('domain_events_ws_created_idx').on(t.workspaceId, t.createdAt),
  index('domain_events_resource_idx').on(t.resourceType, t.resourceId),
]);

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed' | 'dead';
export const webhookDeliveries = pgTable('webhook_deliveries', {
  id: id(),
  workspaceId: wsRef(),
  endpointId: uuid('endpoint_id').notNull().references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').references(() => domainEvents.id, { onDelete: 'set null' }),
  type: text('type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  attempt: integer('attempt').notNull().default(0),
  status: text('status').$type<WebhookDeliveryStatus>().notNull().default('pending'),
  responseStatus: integer('response_status'),
  /** Truncated to 2 KB. */
  responseBody: text('response_body'),
  error: text('error'),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.createdAt),
  index('webhook_deliveries_pending_idx').on(t.status, t.nextAttemptAt),
]);

// ───────────────────────── Collaborative editor (agent E) ─────────────────────────

export const documents = pgTable('documents', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('Untitled document'),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  matterId: uuid('matter_id').references(() => matters.id, { onDelete: 'set null' }),
  /** Yjs document state (encodeStateAsUpdate of a `gc: false` doc). */
  ydoc: bytea('ydoc'),
  /** Plain-text projection for search and AI. */
  contentText: text('content_text').notNull().default(''),
  version: integer('version').notNull().default(0),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index('documents_ws_idx').on(t.workspaceId, t.updatedAt),
  index('documents_project_idx').on(t.projectId),
  index('documents_matter_idx').on(t.matterId),
]);

export const documentSnapshots = pgTable('document_snapshots', {
  id: id(),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  label: text('label').notNull().default(''),
  /** Y.encodeSnapshot. */
  snapshot: bytea('snapshot').notNull(),
  /** Full state at the snapshot (restore without replaying history). */
  state: bytea('state').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('document_snapshots_doc_idx').on(t.documentId, t.createdAt)]);

export const documentComments = pgTable('document_comments', {
  id: id(),
  documentId: uuid('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  /** Root comment id for replies (null = a thread root). */
  threadId: uuid('thread_id'),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  body: text('body').notNull(),
  /** Encoded Y.RelativePosition start and end (roots only). */
  anchorStart: bytea('anchor_start'),
  anchorEnd: bytea('anchor_end'),
  quote: text('quote').notNull().default(''),
  resolved: boolean('resolved').notNull().default(false),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('document_comments_doc_idx').on(t.documentId, t.createdAt)]);
