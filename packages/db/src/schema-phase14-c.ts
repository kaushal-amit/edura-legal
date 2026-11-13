import { customType, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { GridRiskLevel, GridRiskRule } from '@edura/shared';
import { gridCells, gridColumns, grids, users, workspaces } from './schema.js';

// Phase 14 — P3: case-law source credentials per workspace, review-grid risk rules and AI risk assessments.
// Dev SQL: packages/db/dev/phase14-c.sql (the lead folds it into a migration).

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const ts = (name: string) => timestamp(name, { withTimezone: true });
const meta = () => jsonb('metadata').$type<Record<string, unknown>>().notNull().default({});

/**
 * A workspace's own credential for a public source (today: the CourtListener API token). The secret is encrypted
 * with the workspace data key (AES-256-GCM); the server-wide environment token stays as the fallback.
 */
export const workspaceSourceCredentials = pgTable('workspace_source_credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull(),
  secretEnc: bytea('secret_enc').notNull(),
  /** Last four characters, for display. */
  hint: text('hint').notNull().default(''),
  status: text('status').$type<'untested' | 'ok' | 'failed'>().notNull().default('untested'),
  lastTestedAt: ts('last_tested_at'),
  lastTestMessage: text('last_test_message'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('workspace_source_credentials_uq').on(t.workspaceId, t.sourceId)]);

/** A risk rule per review-grid column ("flag if the answer is No", "flag if amount > X", AI-assessed). */
export const gridColumnRiskRules = pgTable('grid_column_risk_rules', {
  columnId: uuid('column_id').primaryKey().references(() => gridColumns.id, { onDelete: 'cascade' }),
  gridId: uuid('grid_id').notNull().references(() => grids.id, { onDelete: 'cascade' }),
  rule: jsonb('rule').$type<GridRiskRule>().notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  metadata: meta(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('grid_column_risk_rules_grid_idx').on(t.gridId)]);

/**
 * AI-assessed risk of a cell under its column's AI rule. Stale (and re-assessed) when the answer or the rule
 * changes: `value_hash` and `rule_hash` record what was assessed. Deterministic rules are computed on read.
 */
export const gridCellRisks = pgTable('grid_cell_risks', {
  cellId: uuid('cell_id').primaryKey().references(() => gridCells.id, { onDelete: 'cascade' }),
  gridId: uuid('grid_id').notNull().references(() => grids.id, { onDelete: 'cascade' }),
  columnId: uuid('column_id').notNull().references(() => gridColumns.id, { onDelete: 'cascade' }),
  level: text('level').$type<GridRiskLevel>().notNull(),
  reason: text('reason').notNull().default(''),
  valueHash: text('value_hash').notNull(),
  ruleHash: text('rule_hash').notNull(),
  model: text('model'),
  metadata: meta(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('grid_cell_risks_grid_idx').on(t.gridId)]);
