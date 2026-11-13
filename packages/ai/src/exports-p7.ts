// Phase 7 — background exports, shared by the API (synchronous small grid exports, CSV helpers) and the worker
// ('exports' queue): admin CSV exports (audit / usage / query history) and large review-grid exports.
// Generation is idempotent: a job first claims its row with a conditional update, so a duplicate or re-queued job is a no-op.
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import {
  adminExports, and, asc, auditEvents, desc, encryptBytes, eq, files, getDb, grids, gridCells, gridColumns, gridExports, gridRowFiles, gridRows,
  gte, inArray, isNull, lt, messages, notify, sql, threads, usageEvents, users, type NotificationRow,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import { workspaceDataKey, getStorage } from '@edura/retrieval';
import { GRID_EXPORT_TTL_DAYS, type Citation, type GridDetailDTO } from '@edura/shared';
import { FEEDBACK_EXPORT_HEADER, feedbackExportCells, feedbackExportRows } from './value-p13/feedback.js'; // Phase 13 — V

/** How long a finished admin export stays downloadable. */
export const EXPORT_TTL_MS = 7 * 86_400_000;
/** A job still queued / running after this long is considered lost (API or worker restarted) and is re-queued. */
export const EXPORT_STUCK_MS = 10 * 60_000;
const PAGE = 5000;
const MAX_ROWS = 500_000;

// ───────────────────────── CSV / spreadsheet helpers ─────────────────────────

/** Quotes a CSV cell; neutralises spreadsheet formulas (=, +, -, @). */
export function csvCell(v: unknown): string {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export const csvRow = (cells: unknown[]): string => cells.map(csvCell).join(',');

/** Neutralises spreadsheet formula injection in exported, model- or user-authored cell text. */
export function spreadsheetSafe(value: string): string {
  if (/^[+-]?[\d.,\s%$€£]+$/.test(value)) return value; // a plain (possibly negative) number
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** "file.pdf, p. 3: "quoted text"" per citation, newline separated, capped for spreadsheet cells. */
export function snippetText(citations: Citation[]): string {
  const lines = citations.map((c) => {
    const where = c.target.kind === 'file' ? `${c.target.fileName}${c.target.page != null ? `, p. ${c.target.page}` : ''}` : c.target.title;
    return `${where}: "${(c.quote ?? '').replace(/\s+/g, ' ').trim()}"`;
  });
  const text = lines.join('\n');
  return text.length > 2000 ? `${text.slice(0, 1997)}...` : text;
}

/** Header + one line per row. With `snippets`, each answer column is followed by a "<title> (sources)" column. */
export function exportTable(
  d: Pick<GridDetailDTO, 'columns' | 'rows' | 'cells'>, opts: { snippets?: boolean; groupNames?: Map<string, string[]> } = {},
): string[][] {
  const byKey = new Map(d.cells.map((c) => [`${c.rowId}:${c.columnId}`, c]));
  const header = ['Document'];
  for (const c of d.columns) {
    header.push(c.title);
    if (opts.snippets) header.push(`${c.title} (sources)`);
  }
  return [
    header,
    ...d.rows.map((r) => {
      const grouped = opts.groupNames?.get(r.id);
      const line = [spreadsheetSafe(grouped?.length ? `${r.fileName} (+ ${grouped.join('; ')})` : r.fileName)];
      for (const c of d.columns) {
        const cell = byKey.get(`${r.id}:${c.id}`);
        line.push(spreadsheetSafe(cell?.value ?? ''));
        if (opts.snippets) line.push(spreadsheetSafe(cell ? snippetText(cell.citations ?? []) : ''));
      }
      return line;
    }),
  ];
}

export function renderExport(table: string[][], format: 'csv' | 'xlsx'): { buffer: Buffer; contentType: string } {
  if (format === 'csv') {
    return { buffer: Buffer.from('﻿' + Papa.unparse(table), 'utf8'), contentType: 'text/csv; charset=utf-8' };
  }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(table);
  ws['!cols'] = table[0]!.map((h, i) => ({ wch: i === 0 ? 40 : h.endsWith('(sources)') ? 60 : 30 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Review');
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/** Loads what an export needs for a grid (rows of deleted files are left out, as in the grid view). */
export async function loadExportData(gridId: string): Promise<Pick<GridDetailDTO, 'columns' | 'rows' | 'cells'> & { groupNames: Map<string, string[]> }> {
  const db = getDb();
  const [columns, rows, cells, groups] = await Promise.all([
    db.select({ id: gridColumns.id, title: gridColumns.title }).from(gridColumns).where(eq(gridColumns.gridId, gridId)).orderBy(asc(gridColumns.ordinal)),
    db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileId: gridRows.fileId, fileName: files.name })
      .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(gridRows.gridId, gridId), isNull(files.deletedAt))).orderBy(asc(gridRows.ordinal)),
    db.select({ rowId: gridCells.rowId, columnId: gridCells.columnId, value: gridCells.value, citations: gridCells.citations })
      .from(gridCells).where(eq(gridCells.gridId, gridId)),
    db.select({ rowId: gridRowFiles.rowId, name: files.name }).from(gridRowFiles).innerJoin(files, eq(files.id, gridRowFiles.fileId))
      .where(eq(gridRowFiles.gridId, gridId)).orderBy(asc(gridRowFiles.ordinal)),
  ]);
  const groupNames = new Map<string, string[]>();
  for (const g of groups) groupNames.set(g.rowId, [...(groupNames.get(g.rowId) ?? []), g.name]);
  return {
    columns: columns as GridDetailDTO['columns'],
    rows,
    cells: cells as unknown as GridDetailDTO['cells'],
    groupNames,
  };
}

// ───────────────────────── admin exports ─────────────────────────

const mergeMeta = (col: typeof adminExports.metadata | typeof gridExports.metadata, patch: Record<string, unknown>) =>
  sql`${col} || ${JSON.stringify(patch)}::jsonb`;

/**
 * Builds one admin CSV (audit / usage / queries) page by page, encrypts it with the workspace data key and stores it.
 * Claims the row first (queued|pending to running); returns false when another job already has it or it is finished.
 */
export async function runAdminExport(id: string, log: (msg: string) => void = () => undefined): Promise<boolean> {
  const db = getDb();
  const [row] = await db.update(adminExports).set({ status: 'running', metadata: mergeMeta(adminExports.metadata, { claimedAt: new Date().toISOString() }) })
    .where(and(eq(adminExports.id, id), inArray(adminExports.status, ['queued', 'pending']))).returning();
  if (!row) return false;
  try {
    const days = Number((row.params as { days?: number }).days ?? 30);
    const since = new Date(Date.now() - days * 86_400_000);
    const lines: string[] = [];
    const ws = row.workspaceId;
    if (row.kind === 'audit') {
      const action = (row.params as { action?: string }).action;
      lines.push(csvRow(['time', 'user', 'action', 'resource_type', 'resource_id', 'ip', 'details']));
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const rows = await db.select({ e: auditEvents, email: users.email }).from(auditEvents).leftJoin(users, eq(users.id, auditEvents.userId))
          .where(and(eq(auditEvents.workspaceId, ws), gte(auditEvents.createdAt, since), action ? eq(auditEvents.action, action as never) : undefined))
          .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id)).limit(PAGE).offset(offset);
        for (const { e, email } of rows) lines.push(csvRow([e.createdAt, email ?? '', e.action, e.resourceType ?? '', e.resourceId ?? '', e.ip ?? '', JSON.stringify(e.metadata ?? {})]));
        if (rows.length < PAGE) break;
      }
    } else if (row.kind === 'usage') {
      lines.push(csvRow(['time', 'user', 'feature', 'model', 'tier', 'input_tokens', 'output_tokens', 'latency_ms']));
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const rows = await db.select({ u: usageEvents, email: users.email }).from(usageEvents).leftJoin(users, eq(users.id, usageEvents.userId))
          .where(and(eq(usageEvents.workspaceId, ws), gte(usageEvents.createdAt, since)))
          .orderBy(desc(usageEvents.createdAt), desc(usageEvents.id)).limit(PAGE).offset(offset);
        for (const { u, email } of rows) lines.push(csvRow([u.createdAt, email ?? '', u.feature, u.model, u.tier ?? '', u.inputTokens, u.outputTokens, u.latencyMs ?? '']));
        if (rows.length < PAGE) break;
      }
    } else if (row.kind === 'feedback') { // Phase 13 — V: answer feedback (thumbs and reasons)
      lines.push(csvRow(FEEDBACK_EXPORT_HEADER));
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const rows = await feedbackExportRows(ws, since, offset, PAGE);
        for (const r of rows) lines.push(csvRow(feedbackExportCells(r)));
        if (rows.length < PAGE) break;
      }
    } else {
      lines.push(csvRow(['time', 'user', 'thread_id', 'thread_title', 'query']));
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const rows = await db.select({ m: messages, t: threads, email: users.email }).from(messages)
          .innerJoin(threads, eq(threads.id, messages.threadId)).leftJoin(users, eq(users.id, threads.ownerId))
          .where(and(eq(threads.workspaceId, ws), eq(messages.role, 'user'), gte(messages.createdAt, since)))
          .orderBy(desc(messages.createdAt), desc(messages.id)).limit(PAGE).offset(offset);
        for (const { m, t, email } of rows) lines.push(csvRow([m.createdAt, email ?? '', t.id, t.title, m.content.slice(0, 10_000)]));
        if (rows.length < PAGE) break;
      }
    }
    const csv = Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
    const key = await workspaceDataKey(ws);
    const storageKey = `${ws}/exports/${id}.csv.enc`;
    await getStorage().put(storageKey, encryptBytes(key, csv));
    await db.update(adminExports).set({ status: 'ready', storageKey, rowCount: lines.length - 1, sizeBytes: csv.length, finishedAt: new Date(), error: null })
      .where(eq(adminExports.id, id));
  } catch (e) {
    log(`admin export ${id} failed: ${(e as Error).message}`);
    await db.update(adminExports).set({ status: 'failed', error: (e as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(adminExports.id, id));
  }
  return true;
}

/** Marks past-expiry admin exports expired and deletes their blobs. Returns how many expired. */
export async function expireAdminExports(workspaceId?: string): Promise<number> {
  const db = getDb();
  const scope = workspaceId ? eq(adminExports.workspaceId, workspaceId) : undefined;
  const old = await db.select().from(adminExports).where(and(lt(adminExports.expiresAt, new Date()), eq(adminExports.status, 'ready'), scope));
  for (const r of old) {
    if (r.storageKey) await getStorage().delete(r.storageKey).catch(() => undefined);
    await db.update(adminExports).set({ status: 'expired', storageKey: null }).where(eq(adminExports.id, r.id));
  }
  return old.length;
}

// ───────────────────────── grid exports ─────────────────────────

/** Same shape as the API's live notification push: `{ type: 'notification', notification }`. */
const pushNotification = (userId: string, n: NotificationRow): Promise<void> =>
  publish(channel.notifications(userId), {
    type: 'notification',
    notification: { id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, readAt: n.readAt ? n.readAt.toISOString() : null, createdAt: n.createdAt.toISOString() },
  });

async function safeNotify(input: Parameters<typeof notify>[0], log: (msg: string) => void): Promise<void> {
  try { await notify(input, pushNotification); } catch (e) { log(`notify ${input.kind} failed: ${(e as Error).message}`); }
}

/**
 * Builds one background grid export, stores it on the row and notifies the requester (`grid.export_ready` /
 * `grid.export_failed`). Claims the row first; returns false when another job already has it or it is finished.
 */
export async function runGridExport(id: string, log: (msg: string) => void = () => undefined): Promise<boolean> {
  const db = getDb();
  const [e] = await db.update(gridExports).set({ status: 'running', metadata: mergeMeta(gridExports.metadata, { claimedAt: new Date().toISOString() }) })
    .where(and(eq(gridExports.id, id), inArray(gridExports.status, ['queued', 'pending']))).returning();
  if (!e) return false;
  const [grid] = await db.select({ id: grids.id, name: grids.name, projectId: grids.projectId }).from(grids).where(eq(grids.id, e.gridId)).limit(1);
  const gridName = grid?.name ?? 'grid';
  const link = grid ? (grid.projectId ? `/vault/${grid.projectId}/grids/${grid.id}` : `/grids/${grid.id}`) : '/vault'; // Phase 8 — G: standalone tables
  try {
    if (!grid) throw new Error('grid no longer exists');
    const d = await loadExportData(grid.id);
    const out = renderExport(exportTable(d, { snippets: e.snippets, groupNames: d.groupNames }), e.format);
    await db.update(gridExports).set({
      status: 'ready', data: out.buffer, sizeBytes: out.buffer.length, error: null,
      metadata: mergeMeta(gridExports.metadata, { rows: d.rows.length, columns: d.columns.length }),
    }).where(eq(gridExports.id, id));
    try {
      await db.insert(auditEvents).values({
        workspaceId: e.workspaceId, userId: e.userId, action: 'grid.export_ready', resourceType: 'grid', resourceId: grid.id,
        metadata: { exportId: id, format: e.format, rows: d.rows.length, snippets: e.snippets }, ip: null,
      });
    } catch (err) { log(`audit grid.export_ready failed: ${(err as Error).message}`); }
    await safeNotify({
      workspaceId: e.workspaceId, userIds: [e.userId], kind: 'grid.export_ready',
      title: `Your export of "${gridName}" is ready`,
      body: `${d.rows.length} documents × ${d.columns.length} columns (${e.format.toUpperCase()}). The file is kept for ${GRID_EXPORT_TTL_DAYS} days.`,
      link: `${link}?export=${id}`,
    }, log);
  } catch (err) {
    log(`grid export ${id} failed: ${(err as Error).message}`);
    await db.update(gridExports).set({ status: 'failed', error: 'The export could not be created.' }).where(eq(gridExports.id, id)).catch(() => undefined);
    await safeNotify({ workspaceId: e.workspaceId, userIds: [e.userId], kind: 'grid.export_failed', title: `Your export of "${gridName}" failed`, link }, log);
  }
  return true;
}
