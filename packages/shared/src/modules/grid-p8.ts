// Phase 8 — G: review tables in Assist (search_grid), standalone tables, large-table paging, per-column answer
// language, folder → file groups, the full-screen row previewer and Improve-prompt for grid questions.
import { z } from 'zod';
import type { Citation } from '../citations.js';
import type { GridCellDTO, GridColumnDTO, GridRowDTO } from '../dto.js';

/** Grids with more rows than this are served page by page (GET /grids/:id?paged=1 and GET /grids/:id/rows). */
export const GRID_PAGE_THRESHOLD = 500;
export const GRID_PAGE_SIZE_DEFAULT = 200;
export const GRID_PAGE_SIZE_MAX = 1000;
/** Phase 11 — J (F6): a cell `running` for longer than this (no live job is working on it) is recovered to `pending`. */
export const GRID_CELL_STALE_MS = 10 * 60_000;

export const GridRowsPageQuerySchema = z.object({
  /** Opaque cursor from the previous page (`nextCursor`). */
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(GRID_PAGE_SIZE_MAX).default(GRID_PAGE_SIZE_DEFAULT),
});
export type GridRowsPageQuery = z.infer<typeof GridRowsPageQuerySchema>;

export interface GridRowsPageDTO {
  gridId: string;
  rows: GridRowDTO[];
  cells: GridCellDTO[];
  nextCursor: string | null;
  totalRows: number;
}

/** Cursor = the last row's ordinal and id ("<ordinal>:<uuid>"), so paging is stable while rows are added. */
export function encodeGridCursor(ordinal: number, id: string): string {
  return `${ordinal}:${id}`;
}
export function decodeGridCursor(cursor: string | undefined | null): { ordinal: number; id: string } | null {
  if (!cursor) return null;
  const m = cursor.match(/^(-?\d{1,9}):([0-9a-f-]{36})$/i);
  return m ? { ordinal: Number(m[1]), id: m[2]!.toLowerCase() } : null;
}

// ───────────── per-column answer language ─────────────

export const GRID_ANSWER_LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'sv', 'da', 'ja', 'zh', 'ar'] as const;
export type GridAnswerLanguage = (typeof GRID_ANSWER_LANGUAGES)[number];
export const GRID_ANSWER_LANGUAGE_NAMES: Record<GridAnswerLanguage, string> = {
  en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', pl: 'Polish',
  sv: 'Swedish', da: 'Danish', ja: 'Japanese', zh: 'Chinese', ar: 'Arabic',
};
export const ColumnLanguageSchema = z.object({
  /** null = the document's / workspace default language. */
  language: z.enum(GRID_ANSWER_LANGUAGES).nullable(),
  /** Re-run the column's unprotected cells so answers follow the new language (default true). */
  rerun: z.boolean().default(true),
});
export interface GridColumnLanguagesDTO { gridId: string; columns: { columnId: string; language: GridAnswerLanguage | null }[] }

// ───────────── folder → file groups ─────────────

export const GroupFolderSchema = z.object({
  folderId: z.string().uuid(),
  /** 'folder': the whole folder (with subfolders) becomes one row. 'subfolders': one row per direct subfolder. */
  mode: z.enum(['folder', 'subfolders']).default('folder'),
});
export interface GroupFolderResultDTO { groups: { rowId: string; fileName: string; grouped: number }[]; added: number; cells: number }

// ───────────── row previewer ─────────────

export interface GridRowPreviewDTO {
  gridId: string;
  row: GridRowDTO;
  /** Row position in the grid order (1-based) and the neighbours, for previous / next. */
  position: number;
  totalRows: number;
  prevRowId: string | null;
  nextRowId: string | null;
  groupFiles: { id: string; name: string }[];
  columns: GridColumnDTO[];
  cells: GridCellDTO[];
  /** The document's text (first part) so the previewer can show passages next to the answers. */
  text: string;
  textTruncated: boolean;
}

// ───────────── Improve-prompt for grid questions ─────────────

export const ImproveGridQuestionSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
  title: z.string().trim().max(120).optional(),
  type: z.string().max(40).optional(),
});
export interface ImprovedGridQuestionDTO { prompt: string; changed: boolean }

// ───────────── Assist: search_grid ─────────────

/** A matching cell returned by search_grid (also used by the unit tests of the ranking). */
export interface GridSearchHitDTO {
  gridId: string; gridName: string; rowId: string; fileName: string; columnId: string; columnTitle: string;
  value: string | null; score: number; citations: Citation[];
}

// ───────────── standalone tables ─────────────

/** Assist nudge: offer a review table when a thread has at least this many attached files. */
export const GRID_NUDGE_MIN_FILES = 3;
