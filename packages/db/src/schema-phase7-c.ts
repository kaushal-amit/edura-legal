import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects, users, workspaces } from './schema.js';

// Phase 7 — C (Vault and governance). Every table has `metadata jsonb`.
// The recycle bin itself uses projects.deleted_at / files.deleted_at (see "Phase 7 — C" in schema.ts).

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/** Per-project controls: view-only restrictions and a project-level retention period. */
export const projectControls = pgTable('project_controls', {
  projectId: uuid('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  workspaceId: wsRef(),
  /** When true, users with view-only access cannot download or duplicate files, nor see grid prompts. */
  restrictViewers: boolean('restrict_viewers').notNull().default(false),
  /** Files in this project older than this many days are moved to the recycle bin (null = none). */
  retentionDays: integer('retention_days'),
  metadata: meta(),
  updatedAt: updatedAt(),
});

/** The workspace's list of client and matter numbers (imported by CSV). */
export const clientMatters = pgTable('client_matters', {
  id: id(),
  workspaceId: wsRef(),
  clientNumber: text('client_number').notNull(),
  matterNumber: text('matter_number').notNull(),
  clientName: text('client_name').notNull().default(''),
  matterName: text('matter_name').notNull().default(''),
  /** Client AI policy text shown for acknowledgement (optional, per client-matter). */
  policyText: text('policy_text'),
  active: boolean('active').notNull().default(true),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('client_matters_uq').on(t.workspaceId, t.clientNumber, t.matterNumber),
  index('client_matters_ws_idx').on(t.workspaceId),
]);

export type ClientMatterResource = 'thread' | 'project' | 'grid';
/** A client-matter tag on a thread, project or grid (one per resource). */
export const clientMatterTags = pgTable('client_matter_tags', {
  id: id(),
  workspaceId: wsRef(),
  resourceType: text('resource_type').$type<ClientMatterResource>().notNull(),
  resourceId: uuid('resource_id').notNull(),
  clientMatterId: uuid('client_matter_id').notNull().references(() => clientMatters.id, { onDelete: 'cascade' }),
  taggedBy: uuid('tagged_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('client_matter_tags_uq').on(t.resourceType, t.resourceId),
  index('client_matter_tags_cm_idx').on(t.clientMatterId),
]);

/** Workspace governance settings (one row per workspace). */
export const governanceSettings = pgTable('governance_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  /** A client-matter number is required before the first Assist query in a thread. */
  requireClientMatter: boolean('require_client_matter').notNull().default(false),
  /** Users must acknowledge the client AI policy before the first query for a client-matter. */
  requireAck: boolean('require_ack').notNull().default(false),
  /** Default policy text when a client-matter has none. */
  policyText: text('policy_text').notNull().default(''),
  policyVersion: integer('policy_version').notNull().default(1),
  /** Days the recycle bin keeps items (default 30). */
  recycleDays: integer('recycle_days').notNull().default(30),
  metadata: meta(),
  updatedAt: updatedAt(),
});

/** A user's acknowledgement of the client AI policy for one client-matter. */
export const clientMatterAcks = pgTable('client_matter_acks', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  clientMatterId: uuid('client_matter_id').notNull().references(() => clientMatters.id, { onDelete: 'cascade' }),
  policyVersion: integer('policy_version').notNull(),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('client_matter_acks_uq').on(t.userId, t.clientMatterId, t.policyVersion)]);

export type AdminExportKind = 'audit' | 'usage' | 'queries' | 'feedback'; // Phase 13 — V: feedback
export type AdminExportStatus = 'queued' | 'pending' | 'running' | 'ready' | 'failed' | 'expired';
/** Background CSV exports (audit log, usage, query history): stored encrypted until they expire. */
export const adminExports = pgTable('admin_exports', {
  id: id(),
  workspaceId: wsRef(),
  requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
  kind: text('kind').$type<AdminExportKind>().notNull(),
  params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<AdminExportStatus>().notNull().default('pending'),
  storageKey: text('storage_key'),
  rowCount: integer('row_count'),
  sizeBytes: integer('size_bytes'),
  error: text('error'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('admin_exports_ws_idx').on(t.workspaceId, t.createdAt)]);
