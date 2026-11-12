// Phase 11 — J: keyset paging for long lists (matters, contracts, project files).
import type { FileDTO } from '../dto.js';

/** GET /projects/:id/files: default and maximum page size. */
export const PROJECT_FILES_PAGE_DEFAULT = 200;
export const PROJECT_FILES_PAGE_MAX = 1000;

/** GET /projects/:id/files?paged=1 */
export interface ProjectFilesPageDTO {
  items: FileDTO[];
  /** Pass as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

/**
 * Cursor for lists ordered newest first by a timestamp, then id: "<ISO time with microseconds>|<uuid>". The time is
 * the database value to the microsecond (a JS Date would truncate it), so keyset comparisons are exact.
 */
export function encodeListCursor(at: string, id: string): string {
  return `${at}|${id}`;
}

export function decodeListCursor(cursor: string | undefined | null): { at: string; id: string } | null {
  if (!cursor) return null;
  const m = cursor.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  if (!m || Number.isNaN(new Date(m[1]!).getTime())) return null;
  return { at: m[1]!, id: m[2]!.toLowerCase() };
}
