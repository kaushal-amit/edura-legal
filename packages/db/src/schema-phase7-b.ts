import { boolean, customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { files, gridCells, gridColumns, gridRows, grids, users, workspaces } from './schema.js';

// Phase 7 — B: review grid upgrades (docs/08-phase7-gap-analysis.md §2 B). Every table has `metadata jsonb`.
// Existing grid tables are unchanged; per-grid / per-column / per-cell / per-row state lives in side tables.

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});
const gridRef = () => uuid('grid_id').notNull().references(() => grids.id, { onDelete: 'cascade' });

/** B3: grid-level instructions applied to every column. */
export const gridSettings = pgTable('grid_settings', {
  gridId: uuid('grid_id').primaryKey().references(() => grids.id, { onDelete: 'cascade' }),
  instructions: text('instructions').notNull().default(''),
  metadata: meta(),
  updatedAt: updatedAt(),
});

/** B2: conditional columns (answers of other columns as context). Reference files use grid_columns.reference_file_id. */
export const gridColumnConfigs = pgTable('grid_column_configs', {
  columnId: uuid('column_id').primaryKey().references(() => gridColumns.id, { onDelete: 'cascade' }),
  gridId: gridRef(),
  dependsOn: jsonb('depends_on').$type<string[]>().notNull().default([]),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [index('grid_column_configs_grid_idx').on(t.gridId)]);

export type GridCellFlagValue = 'red' | 'amber' | 'green' | 'blue' | 'purple';

/** B6: verify / lock / colour flag per cell. Verified and locked cells are never overwritten by a run. */
export const gridCellMarks = pgTable('grid_cell_marks', {
  cellId: uuid('cell_id').primaryKey().references(() => gridCells.id, { onDelete: 'cascade' }),
  gridId: gridRef(),
  verified: boolean('verified').notNull().default(false),
  verifiedBy: uuid('verified_by').references(() => users.id, { onDelete: 'set null' }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  locked: boolean('locked').notNull().default(false),
  lockedBy: uuid('locked_by').references(() => users.id, { onDelete: 'set null' }),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  flag: text('flag').$type<GridCellFlagValue>(),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [index('grid_cell_marks_grid_idx').on(t.gridId)]);

/** B6: threaded comments on a cell. */
export const gridCellComments = pgTable('grid_cell_comments', {
  id: id(),
  gridId: gridRef(),
  cellId: uuid('cell_id').notNull().references(() => gridCells.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id'),
  authorId: uuid('author_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by'),
  metadata: meta(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('grid_cell_comments_cell_idx').on(t.cellId, t.createdAt), index('grid_cell_comments_grid_idx').on(t.gridId)]);

/** B8: reviewer assignment and star per row. */
export const gridRowMeta = pgTable('grid_row_meta', {
  rowId: uuid('row_id').primaryKey().references(() => gridRows.id, { onDelete: 'cascade' }),
  gridId: gridRef(),
  assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
  starred: boolean('starred').notNull().default(false),
  metadata: meta(),
  updatedAt: updatedAt(),
}, (t) => [index('grid_row_meta_grid_idx').on(t.gridId)]);

/** B8: file groups — extra files covered by one row (e.g. an email and its attachments). */
export const gridRowFiles = pgTable('grid_row_files', {
  id: id(),
  gridId: gridRef(),
  rowId: uuid('row_id').notNull().references(() => gridRows.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull().default(0),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('grid_row_files_uq').on(t.gridId, t.fileId), index('grid_row_files_row_idx').on(t.rowId)]);

/** B9: per-user grid stars on the grids home page. */
export const gridStars = pgTable('grid_stars', {
  gridId: gridRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.gridId, t.userId] }), index('grid_stars_user_idx').on(t.userId)]);

/** B10: background exports of large grids (kept until expires_at). */
export const gridExports = pgTable('grid_exports', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  gridId: gridRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  format: text('format').$type<'csv' | 'xlsx'>().notNull(),
  snippets: boolean('snippets').notNull().default(false),
  status: text('status').$type<'queued' | 'pending' | 'running' | 'ready' | 'failed'>().notNull().default('pending'),
  fileName: text('file_name').notNull(),
  data: bytea('data'),
  sizeBytes: integer('size_bytes'),
  error: text('error'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('grid_exports_grid_idx').on(t.gridId, t.createdAt)]);

/** B11: natural-language table action plans (proposed → applied / discarded / failed). */
export const gridActionPlans = pgTable('grid_action_plans', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  gridId: gridRef(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  instruction: text('instruction').notNull(),
  summary: text('summary').notNull().default(''),
  operations: jsonb('operations').$type<unknown[]>().notNull().default([]),
  status: text('status').$type<'proposed' | 'applied' | 'discarded' | 'failed'>().notNull().default('proposed'),
  results: jsonb('results').$type<unknown[] | null>(),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  metadata: meta(),
  createdAt: createdAt(),
}, (t) => [index('grid_action_plans_grid_idx').on(t.gridId, t.createdAt)]);
