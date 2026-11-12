// Phase 11 — J (F11, F12): keyset paging helpers for newest-first lists.
import { sql } from '@edura/db';
import { decodeListCursor } from '@edura/shared';

type Col = Parameters<typeof sql>[1];

/** The column's timestamp to the microsecond as an ISO string (cursor value; a JS Date would drop microseconds). */
export const isoMicros = (col: Col) => sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Rows strictly after the cursor in (time desc, id desc) order; undefined without a valid cursor. */
export function afterCursor(timeCol: Col, idCol: Col, cursor: string | null | undefined) {
  const c = decodeListCursor(cursor);
  return c ? sql`(${timeCol}, ${idCol}) < (${c.at}::timestamptz, ${c.id}::uuid)` : undefined;
}
