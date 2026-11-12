// Phase 7 — B: review grid upgrades (agent B). Zod schemas and DTOs shared by the API, the worker and the web app.
// See docs/08-phase7-gap-analysis.md §2 B1–B11.
import { z } from 'zod';
import { GRID_COLUMN_TYPES, type GridColumnType, type SharePermission } from '../enums.js';

// ───────────────────────── Constants ─────────────────────────

export const GRID_CELL_FLAGS = ['red', 'amber', 'green', 'blue', 'purple'] as const;
export type GridCellFlag = (typeof GRID_CELL_FLAGS)[number];

/** Column types answered without the model (users type values). */
export const GRID_MANUAL_COLUMN_TYPES: readonly GridColumnType[] = ['manual'];
export const isManualColumnType = (t: GridColumnType | string): boolean => (GRID_MANUAL_COLUMN_TYPES as readonly string[]).includes(t);

/** Exports above this many cells are built in the background and the user is notified when ready. */
export const GRID_EXPORT_SYNC_CELL_LIMIT = 5_000;
export const GRID_EXPORT_TTL_DAYS = 7;
export const GRID_INSTRUCTIONS_MAX = 4_000;
export const GRID_MAX_DEPENDENCIES = 10;
export const GRID_ACTION_MAX_OPERATIONS = 25;

/** Opt-in feature keys this module checks (see the admin feature controls). */
export const GRID_FEATURE_KEYS = ['table_actions'] as const;
export type GridFeatureKey = (typeof GRID_FEATURE_KEYS)[number];

// ───────────────────────── Grid settings (B3) ─────────────────────────

export const GridSettingsSchema = z.object({
  instructions: z.string().max(GRID_INSTRUCTIONS_MAX).optional(),
});
export type GridSettingsInput = z.infer<typeof GridSettingsSchema>;

// ───────────────────────── Column config (B1, B2, B4, B5) ─────────────────────────

export const ColumnConfigSchema = z.object({
  /** Other columns of the same grid whose answers are given to this column as context; it runs after them. */
  dependsOn: z.array(z.string().uuid()).max(GRID_MAX_DEPENDENCIES).optional(),
  /** A Vault file given as context to this column for every row (null clears it). */
  referenceFileId: z.string().uuid().nullable().optional(),
  /** Re-run the column's unprotected cells after the change (default true when dependencies change). */
  rerun: z.boolean().optional(),
});
export type ColumnConfigInput = z.infer<typeof ColumnConfigSchema>;

export const SuggestColumnTypeSchema = z.object({
  prompt: z.string().min(1).max(4000),
  title: z.string().max(120).optional(),
});
export interface ColumnTypeSuggestionDTO { type: GridColumnType; options?: string[]; reason: string }

// ───────────────────────── Cell state (B6, B7) ─────────────────────────

export const CELL_MARK_ACTIONS = ['verify', 'unverify', 'lock', 'unlock', 'flag', 'unflag', 'rerun'] as const;
export type CellMarkAction = (typeof CELL_MARK_ACTIONS)[number];

export const CellMarkSchema = z.object({
  action: z.enum(CELL_MARK_ACTIONS),
  flag: z.enum(GRID_CELL_FLAGS).optional(),
}).refine((v) => v.action !== 'flag' || !!v.flag, { message: 'flag is required for the flag action', path: ['flag'] });

export const BulkCellSchema = z.object({
  cellIds: z.array(z.string().uuid()).min(1).max(10_000),
  action: z.enum(CELL_MARK_ACTIONS),
  flag: z.enum(GRID_CELL_FLAGS).optional(),
}).refine((v) => v.action !== 'flag' || !!v.flag, { message: 'flag is required for the flag action', path: ['flag'] });

export interface GridCellMarkDTO {
  cellId: string;
  verified: boolean; verifiedBy: string | null; verifiedAt: string | null;
  locked: boolean; lockedBy: string | null; lockedAt: string | null;
  flag: GridCellFlag | null;
  commentCount: number; openCommentCount: number;
}

export interface BulkCellResultDTO { updated: number; skipped: number; rerun: number; marks: GridCellMarkDTO[] }

export const CellCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000),
  parentId: z.string().uuid().optional(),
});
export const UpdateCellCommentSchema = z.object({
  body: z.string().trim().min(1).max(5000).optional(),
  resolved: z.boolean().optional(),
});
export interface GridCellCommentDTO {
  id: string; cellId: string; parentId: string | null;
  authorId: string; authorName: string;
  body: string; resolved: boolean; createdAt: string; updatedAt: string;
}

// ───────────────────────── Rows (B8) ─────────────────────────

export const RowUpdateSchema = z.object({
  rowIds: z.array(z.string().uuid()).min(1).max(10_000),
  /** null unassigns. */
  assigneeId: z.string().uuid().nullable().optional(),
  starred: z.boolean().optional(),
});
export const RowGroupSchema = z.object({
  /** Files (of the grid's project) added to this row. Rows of those files are merged into this row. */
  fileIds: z.array(z.string().uuid()).min(1).max(50),
});
export interface GridRowMetaDTO {
  rowId: string; assigneeId: string | null; starred: boolean;
  /** Extra files grouped into the row (the row's own file is not repeated). */
  groupFiles: { fileId: string; fileName: string }[];
}
export interface GridMemberDTO { id: string; name: string; email: string }

/** Everything the Phase 7 grid UI adds on top of GridDetailDTO, fetched with one call. */
export interface GridOverlayDTO {
  gridId: string;
  instructions: string;
  columns: { columnId: string; dependsOn: string[]; referenceFileId: string | null; referenceFileName: string | null }[];
  marks: GridCellMarkDTO[];
  rows: GridRowMetaDTO[];
  starred: boolean;
  permission: 'owner' | 'admin' | SharePermission;
  members: GridMemberDTO[];
  features: Record<GridFeatureKey, boolean>;
  exportSyncCellLimit: number;
}

// ───────────────────────── Grids home (B9) ─────────────────────────

export const GRID_HOME_FILTERS = ['all', 'mine', 'shared', 'starred'] as const;
export type GridHomeFilter = (typeof GRID_HOME_FILTERS)[number];
export const GridHomeQuerySchema = z.object({
  filter: z.enum(GRID_HOME_FILTERS).default('all'),
  q: z.string().max(200).optional(),
  projectId: z.string().uuid().optional(),
});
export interface GridHomeItemDTO {
  id: string; name: string; /** Phase 8 — G: null for a standalone table */ projectId: string | null; projectName: string | null;
  ownerId: string; ownerName: string;
  rowCount: number; columnCount: number; updatedAt: string;
  starred: boolean; sharedWithMe: boolean;
  permission: 'owner' | 'admin' | SharePermission;
}

// ───────────────────────── Export (B10) ─────────────────────────

export const GRID_EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export const GridExportSchema = z.object({
  format: z.enum(GRID_EXPORT_FORMATS).default('xlsx'),
  snippets: z.boolean().default(false),
});
export type GridExportStatus = 'pending' | 'ready' | 'failed';
export interface GridExportDTO {
  id: string; gridId: string; format: 'csv' | 'xlsx'; snippets: boolean; status: GridExportStatus;
  fileName: string; sizeBytes: number | null; error: string | null; createdAt: string; expiresAt: string;
}

// ───────────────────────── Natural-language table actions (B11) ─────────────────────────

/** Selects rows. All given conditions must hold. `column` + a value test reads that column's cell. */
export const RowCriteriaSchema = z.object({
  fileNameContains: z.string().max(200).optional(),
  column: z.string().max(200).optional(),
  equals: z.string().max(2000).optional(),
  contains: z.string().max(2000).optional(),
  isEmpty: z.boolean().optional(),
  flag: z.enum(GRID_CELL_FLAGS).optional(),
  verified: z.boolean().optional(),
  starred: z.boolean().optional(),
}).strict();
export type RowCriteria = z.infer<typeof RowCriteriaSchema>;

const colRef = z.string().min(1).max(200); // a column id or (case-insensitive) title
const newColumn = z.object({
  title: z.string().min(1).max(120),
  prompt: z.string().min(1).max(4000),
  type: z.enum(GRID_COLUMN_TYPES),
  options: z.array(z.string().min(1).max(200)).max(20).optional(),
  dependsOn: z.array(colRef).max(GRID_MAX_DEPENDENCIES).optional(),
});

export const TableOperationSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_column'), column: newColumn }).strict(),
  z.object({ op: z.literal('remove_column'), column: colRef }).strict(),
  z.object({
    op: z.literal('revise_column'), column: colRef,
    title: z.string().min(1).max(120).optional(), prompt: z.string().min(1).max(4000).optional(),
    type: z.enum(GRID_COLUMN_TYPES).optional(), options: z.array(z.string().min(1).max(200)).max(20).optional(),
  }).strict(),
  z.object({ op: z.literal('reclassify'), column: colRef, options: z.array(z.string().min(1).max(200)).min(2).max(20) }).strict(),
  z.object({ op: z.literal('bulk_edit_cells'), column: colRef, where: RowCriteriaSchema.default({}), value: z.string().max(10_000) }).strict(),
  z.object({ op: z.literal('add_rows'), where: z.object({ fileNameContains: z.string().max(200).optional(), docType: z.string().max(200).optional() }).strict().default({}) }).strict(),
  z.object({ op: z.literal('remove_rows'), where: RowCriteriaSchema }).strict(),
  z.object({ op: z.literal('flag_cells'), column: colRef, where: RowCriteriaSchema.default({}), flag: z.enum(GRID_CELL_FLAGS).nullable() }).strict(),
  z.object({ op: z.literal('assign_rows'), where: RowCriteriaSchema.default({}), assignee: z.string().min(1).max(320).nullable() }).strict(),
]);
export type TableOperation = z.infer<typeof TableOperationSchema>;

export const TableActionPlanSchema = z.object({
  summary: z.string().max(2000).default(''),
  operations: z.array(TableOperationSchema).max(GRID_ACTION_MAX_OPERATIONS),
});
export type TableActionPlan = z.infer<typeof TableActionPlanSchema>;

export const TableActionRequestSchema = z.object({ instruction: z.string().trim().min(3).max(2000) });
export const ApplyTableActionSchema = z.object({
  /** Apply only these operation indexes (default: all). */
  include: z.array(z.number().int().min(0)).max(GRID_ACTION_MAX_OPERATIONS).optional(),
});

export type TableActionStatus = 'proposed' | 'applied' | 'discarded' | 'failed';
export interface TableOperationResultDTO { index: number; op: TableOperation['op']; ok: boolean; message: string; affected: number }
export interface TableActionPlanDTO {
  id: string; gridId: string; instruction: string; summary: string;
  operations: TableOperation[];
  /** Human-readable line per operation, same order. */
  descriptions: string[];
  warnings: string[];
  status: TableActionStatus;
  results: TableOperationResultDTO[] | null;
  createdAt: string;
}
