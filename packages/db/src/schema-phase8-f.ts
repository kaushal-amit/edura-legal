import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { files, users, workspaces } from './schema.js';

// Phase 8 — agent F tables (Office editing as new file versions, export formatting and Word templates, conversational
// agent / workflow change proposals). Every table has `metadata jsonb`. Dev SQL: migration 0008_phase8.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const wsRef = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

/**
 * Lineage of a Vault file's versions. Each version is its own `files` row (the original is never changed);
 * `rootFileId` is the first version. A file without rows here is a lineage of one (version 1).
 */
export const fileVersions = pgTable('file_versions', {
  id: id(),
  workspaceId: wsRef(),
  rootFileId: uuid('root_file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  parentFileId: uuid('parent_file_id').references(() => files.id, { onDelete: 'set null' }),
  version: integer('version').notNull(),
  operation: text('operation').$type<'original' | 'edit' | 'restore'>().notNull().default('edit'),
  summary: text('summary').notNull().default(''),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('file_versions_file_uq').on(t.fileId),
  uniqueIndex('file_versions_root_version_uq').on(t.rootFileId, t.version),
  index('file_versions_root_idx').on(t.rootFileId),
]);

/** A proposed (then applied or discarded) in-place edit of an Office file. */
export const officeEdits = pgTable('office_edits', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  /** sha256 of the file when the edit was proposed (applying refuses a changed file). */
  fileSha256: text('file_sha256').notNull(),
  format: text('format').$type<'docx' | 'xlsx' | 'pptx'>().notNull(),
  instructions: text('instructions').notNull(),
  status: text('status').$type<'proposed' | 'applied' | 'discarded' | 'failed'>().notNull().default('proposed'),
  summary: text('summary').notNull().default(''),
  changes: jsonb('changes').$type<Record<string, unknown>[]>().notNull().default([]),
  resultFileId: uuid('result_file_id').references(() => files.id, { onDelete: 'set null' }),
  /** 'assist' (Vault file action), 'agent' (a workflow / agent step) or 'api'. */
  origin: text('origin').notNull().default('assist'),
  error: text('error'),
  metadata: meta(),
  createdAt: createdAt(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [index('office_edits_file_idx').on(t.fileId), index('office_edits_ws_user_idx').on(t.workspaceId, t.userId)]);

/** Saved export formatting: `ownerKey` is 'workspace' (admins) or a user id. */
export const exportPreferences = pgTable('export_preferences', {
  workspaceId: wsRef(),
  ownerKey: text('owner_key').notNull(),
  formatting: jsonb('formatting').$type<Record<string, unknown>>().notNull().default({}),
  templateId: uuid('template_id'),
  metadata: meta(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.ownerKey] })]);

/** Uploaded Word templates used for .docx exports (styles, headers / footers and page setup are taken from them). */
export const exportTemplates = pgTable('export_templates', {
  id: id(),
  workspaceId: wsRef(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** The uploaded .docx / .dotx, stored as a loose file (no project). */
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  shared: boolean('shared').notNull().default(false),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('export_templates_ws_idx').on(t.workspaceId)]);

/** "Edit / improve this agent (or workflow)": a proposed configuration and its diff, accepted or rejected by the user. */
export const changeProposals = pgTable('change_proposals', {
  id: id(),
  workspaceId: wsRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  resourceType: text('resource_type').$type<'custom_agent' | 'workflow'>().notNull(),
  resourceId: uuid('resource_id').notNull(),
  kind: text('kind').$type<'edit' | 'improve'>().notNull().default('edit'),
  message: text('message').notNull().default(''),
  /** Version of the resource the proposal was made against (accepting a stale proposal is refused). */
  baseVersion: integer('base_version').notNull(),
  basedOn: uuid('based_on'),
  proposed: jsonb('proposed').$type<Record<string, unknown>>().notNull(),
  diff: jsonb('diff').$type<Record<string, unknown>[]>().notNull().default([]),
  rationale: text('rationale').notNull().default(''),
  recommendations: jsonb('recommendations').$type<Record<string, unknown>[]>().notNull().default([]),
  status: text('status').$type<'proposed' | 'accepted' | 'rejected' | 'stale'>().notNull().default('proposed'),
  metadata: meta(),
  createdAt: createdAt(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [index('change_proposals_resource_idx').on(t.resourceType, t.resourceId)]);
