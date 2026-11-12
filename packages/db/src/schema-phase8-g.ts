import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { projects, threads, users, workspaces } from './schema.js';
import { dmsConnections } from './schema-phase4.js';

// Phase 8 — G: grids in Assist, agentic DMS search, Vault organise agent, Assist suggestions, web domain preferences,
// unified Library (resource tags, templates). Every table has `metadata jsonb`.
// Changes to existing tables (migration 0008): grids.project_id is nullable (standalone review tables);
// library_items gains `kind` and `practice_areas`.

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const ws = () => uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' });

export type DmsAgentSearchRowStatus = 'review' | 'imported' | 'dismissed' | 'empty';

/** G6: one agentic DMS search run from Assist (the plan, the narrowed results, and what was imported). */
export const dmsAgentSearches = pgTable('dms_agent_searches', {
  id: id(),
  workspaceId: ws(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  threadId: uuid('thread_id').references(() => threads.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').notNull().references(() => dmsConnections.id, { onDelete: 'cascade' }),
  queries: jsonb('queries').$type<string[]>().notNull().default([]),
  filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
  results: jsonb('results').$type<unknown[]>().notNull().default([]),
  status: text('status').$type<DmsAgentSearchRowStatus>().notNull().default('review'),
  importedFileIds: jsonb('imported_file_ids').$type<string[]>().notNull().default([]),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('dms_agent_searches_thread_idx').on(t.threadId, t.createdAt)]);

export type VaultOrganisePlanRowStatus = 'proposed' | 'applied' | 'discarded';

/** G6: an "organise this Vault" plan: proposed folder moves and renames, applied only after confirmation. */
export const vaultOrganisePlans = pgTable('vault_organise_plans', {
  id: id(),
  workspaceId: ws(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  instruction: text('instruction').notNull(),
  operations: jsonb('operations').$type<unknown[]>().notNull().default([]),
  summary: text('summary').notNull().default(''),
  status: text('status').$type<VaultOrganisePlanRowStatus>().notNull().default('proposed'),
  result: jsonb('result').$type<Record<string, unknown>>(),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('vault_organise_plans_project_idx').on(t.projectId, t.createdAt)]);

/** G16: workspace web-search domain preferences (admin); users add their own in saved web filters. */
export const webDomainPrefs = pgTable('web_domain_prefs', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  preferredDomains: jsonb('preferred_domains').$type<string[]>().notNull().default([]),
  blockedDomains: jsonb('blocked_domains').$type<string[]>().notNull().default([]),
  updatedBy: uuid('updated_by'),
  metadata: meta(),
  updatedAt: updatedAt(),
});

/** G16: what a user picked from Assist suggestions (the "recent use" half of the ranking). */
export const assistSuggestionUses = pgTable('assist_suggestion_uses', {
  workspaceId: ws(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  refId: text('ref_id').notNull(),
  uses: integer('uses').notNull().default(1),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
  metadata: meta(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.kind, t.refId] })]);

/** G15: practice-area tags on Library resources owned by other modules (workflows, custom agents, playbooks). */
export const libraryResourceTags = pgTable('library_resource_tags', {
  workspaceId: ws(),
  resourceType: text('resource_type').notNull(),
  resourceId: uuid('resource_id').notNull(),
  practiceAreas: jsonb('practice_areas').$type<string[]>().notNull().default([]),
  updatedBy: uuid('updated_by'),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.resourceType, t.resourceId] }), index('library_resource_tags_ws_idx').on(t.workspaceId)]);

export type LibraryTemplateRowFormat = 'docx' | 'xlsx' | 'pptx';

/** G15 / F: uploaded document templates (encrypted blobs in storage), used by document generation and exports. */
export const libraryTemplates = pgTable('library_templates', {
  id: id(),
  workspaceId: ws(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  format: text('format').$type<LibraryTemplateRowFormat>().notNull(),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull(),
  practiceAreas: jsonb('practice_areas').$type<string[]>().notNull().default([]),
  published: boolean('published').notNull().default(false),
  useCount: integer('use_count').notNull().default(0),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('library_templates_ws_idx').on(t.workspaceId, t.createdAt), uniqueIndex('library_templates_key_uq').on(t.storageKey)]);
