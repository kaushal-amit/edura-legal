// Phase 7 — B: review grid upgrades in the AI layer.
//  - runGridJob: the worker's grid job (conditional-column order, protected cells kept, manual columns skipped).
//  - suggestColumnType (B1), planTableActions + describeTableOperation (B11).
import {
  and, asc, eq, getDb, gridCellMarks, gridCells, gridColumnConfigs, gridColumns, inArray, lt, ne, notInArray, or, sql,
} from '@edura/db';
import {
  GRID_ACTION_MAX_OPERATIONS, TableOperationSchema, isManualColumnType,
  type ColumnTypeSuggestionDTO, type GridColumnType, type RowCriteria, type StreamEvent, type TableActionPlan, type TableOperation,
} from '@edura/shared';
import { loadSettings } from './context.js';
import { runGridCell } from './grid.js';
import {
  cellNotProtected, columnLevels, dependentsOf, suggestColumnTypeHeuristic,
} from './grid-p7-core.js';
import { extractJson } from './json.js';
import { callLLM } from './llm/index.js';
import { modelFor } from './routing.js';

export {
  cellNotProtected, columnLevels, dependentsOf, DependencyCycleError, exactQuoteFrom, loadCellContext, normalizeDuration,
  p7CellContext, suggestColumnTypeHeuristic,
} from './grid-p7-core.js';

// ───────────────────────── Grid job (worker) ─────────────────────────

export type GridCellEvent = Extract<StreamEvent, { type: 'grid.cell' }>;
export interface GridJobHooks {
  publish: (e: GridCellEvent) => Promise<void> | void;
  progress?: (pct: number) => Promise<void> | void;
  warn?: (data: Record<string, unknown>, msg: string) => void;
  concurrency?: number;
}

async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (i < items.length) { const item = items[i++]!; await fn(item); }
  });
  await Promise.all(workers);
}

/**
 * Runs a grid job: the given cells (plus the not-yet-answered cells of columns that depend on them, in the same rows),
 * or every pending cell. Columns run level by level so conditional columns see the answers they depend on.
 * Verified / locked cells, manually edited cells and manual-input columns are never sent to the model or overwritten.
 */
/**
 * After a user edits a cell by hand, the cells of columns that depend on it (directly or transitively) in the same
 * row need a fresh answer. Marks those that may run (not edited, verified or locked; not manual columns) pending
 * and returns their ids for the caller to queue.
 */
export async function markDependentCellsPending(gridId: string, columnId: string, rowId: string): Promise<string[]> {
  const db = getDb();
  const [columns, configs] = await Promise.all([
    db.select({ id: gridColumns.id, type: gridColumns.type }).from(gridColumns).where(eq(gridColumns.gridId, gridId)),
    db.select({ columnId: gridColumnConfigs.columnId, dependsOn: gridColumnConfigs.dependsOn }).from(gridColumnConfigs).where(eq(gridColumnConfigs.gridId, gridId)),
  ]);
  const deps = new Map(configs.map((c) => [c.columnId, c.dependsOn ?? []]));
  const graph = columns.map((c) => ({ id: c.id, dependsOn: deps.get(c.id) ?? [] }));
  const manualCols = new Set(columns.filter((c) => isManualColumnType(c.type)).map((c) => c.id));
  const dependents = dependentsOf(graph, [columnId]).filter((id) => id !== columnId && !manualCols.has(id));
  if (!dependents.length) return [];
  const rows = await db.update(gridCells).set({ status: 'pending', error: null, updatedAt: new Date() })
    .where(and(eq(gridCells.gridId, gridId), eq(gridCells.rowId, rowId), inArray(gridCells.columnId, dependents), ne(gridCells.status, 'edited'), cellNotProtected()))
    .returning({ id: gridCells.id });
  return rows.map((r) => r.id);
}

export async function runGridJob(job: { gridId: string; cellIds?: string[] }, hooks: GridJobHooks): Promise<{ done: number; failed: number; skipped: number }> {
  const { gridId } = job;
  const db = getDb();
  const [columns, configs] = await Promise.all([
    db.select({ id: gridColumns.id, type: gridColumns.type }).from(gridColumns).where(eq(gridColumns.gridId, gridId)).orderBy(asc(gridColumns.ordinal)),
    db.select({ columnId: gridColumnConfigs.columnId, dependsOn: gridColumnConfigs.dependsOn }).from(gridColumnConfigs).where(eq(gridColumnConfigs.gridId, gridId)),
  ]);
  const deps = new Map(configs.map((c) => [c.columnId, c.dependsOn ?? []]));
  const graph = columns.map((c) => ({ id: c.id, dependsOn: deps.get(c.id) ?? [] }));
  let levels: string[][];
  try { levels = columnLevels(graph); } catch { levels = [columns.map((c) => c.id)]; } // the API rejects cycles; be safe
  const levelOf = new Map<string, number>();
  levels.forEach((ids, i) => ids.forEach((id) => levelOf.set(id, i)));
  const manualCols = new Set(columns.filter((c) => isManualColumnType(c.type)).map((c) => c.id));

  const base = and(eq(gridCells.gridId, gridId), ne(gridCells.status, 'edited'), cellNotProtected());
  const sel = { id: gridCells.id, rowId: gridCells.rowId, columnId: gridCells.columnId, status: gridCells.status };
  type Cell = { id: string; rowId: string; columnId: string; status: string };

  let done = 0; let failed = 0; let finished = 0; let total = 0;
  /**
   * Phase 11 — J (F7): each cell is claimed atomically (pending → running, RETURNING) right before it is answered, so
   * two jobs for the same grid never answer the same cell; a cell another job holds is skipped. The claim's
   * timestamp is the token runGridCell saves against.
   */
  const runCell = async (c: Cell): Promise<boolean> => {
    const claimedAt = new Date();
    const [claimed] = await db.update(gridCells).set({ status: 'running', error: null, updatedAt: claimedAt })
      .where(and(base, eq(gridCells.id, c.id), eq(gridCells.status, 'pending'))).returning({ id: gridCells.id });
    if (!claimed) return false;
    await hooks.publish({ type: 'grid.cell', gridId, rowId: c.rowId, columnId: c.columnId, status: 'running' });
    try {
      const r = await runGridCell(c.id, { claimedAt });
      done++;
      if (!r.skipped) {
        await hooks.publish({ type: 'grid.cell', gridId, rowId: c.rowId, columnId: c.columnId, status: 'done', value: r.value, verdict: r.verdict, citations: r.citations });
      }
    } catch (e) {
      failed++;
      hooks.warn?.({ gridId, cellId: c.id, err: e instanceof Error ? e.message : String(e) }, 'grid cell failed');
      await hooks.publish({ type: 'grid.cell', gridId, rowId: c.rowId, columnId: c.columnId, status: 'error', value: null });
    }
    return true;
  };
  const settleManual = async (manual: Cell[]): Promise<void> => {
    if (!manual.length) return;
    const settled = await db.update(gridCells).set({ status: 'done', error: null, updatedAt: new Date() })
      .where(and(base, inArray(gridCells.id, manual.map((c) => c.id)), or(eq(gridCells.status, 'pending'), eq(gridCells.status, 'error'))))
      .returning({ id: gridCells.id });
    const ids = new Set(settled.map((r) => r.id));
    for (const c of manual) if (ids.has(c.id)) await hooks.publish({ type: 'grid.cell', gridId, rowId: c.rowId, columnId: c.columnId, status: 'done' });
    done += ids.size;
  };

  if (!job.cellIds?.length) {
    // Full run: every pending cell, column level by column level, a bounded batch at a time (grids can hold millions
    // of cells). Cells another job claims meanwhile are no longer pending and drop out of the next batch.
    const BATCH = 2000;
    let skipped = 0;
    const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(gridCells).where(and(base, eq(gridCells.status, 'pending')));
    total = Number(n);
    for (const levelCols of levels) {
      const manualIds = levelCols.filter((id) => manualCols.has(id));
      const aiIds = levelCols.filter((id) => !manualCols.has(id));
      if (manualIds.length) {
        const manual = await db.select(sel).from(gridCells).where(and(base, eq(gridCells.status, 'pending'), inArray(gridCells.columnId, manualIds)));
        await settleManual(manual);
      }
      if (!aiIds.length) continue;
      const seen = new Set<string>();
      for (;;) {
        const batch = (await db.select(sel).from(gridCells)
          .where(and(base, eq(gridCells.status, 'pending'), inArray(gridCells.columnId, aiIds)))
          .orderBy(asc(gridCells.rowId), asc(gridCells.id)).limit(BATCH)).filter((c) => !seen.has(c.id));
        if (!batch.length) break;
        await mapLimit(batch, hooks.concurrency ?? 12, async (c) => {
          seen.add(c.id);
          if (!(await runCell(c))) skipped++;
          finished++;
          await hooks.progress?.(Math.min(100, Math.round((finished / Math.max(1, total)) * 100)));
        });
      }
    }
    return { done, failed, skipped };
  }

  let cells: Cell[] = await db.select(sel).from(gridCells).where(and(base, inArray(gridCells.id, job.cellIds)));
  const requested = job.cellIds.length;

  // Cascade: cells of dependent columns in the same rows are re-answered after their inputs change.
  if (job.cellIds?.length && cells.length) {
    const dependents = dependentsOf(graph, [...new Set(cells.map((c) => c.columnId))]).filter((id) => !manualCols.has(id));
    if (dependents.length) {
      const have = new Set(cells.map((c) => c.id));
      const extra = await db.select(sel).from(gridCells).where(and(base,
        inArray(gridCells.columnId, dependents), inArray(gridCells.rowId, [...new Set(cells.map((c) => c.rowId))])));
      const add = extra.filter((c) => !have.has(c.id));
      if (add.length) {
        await db.update(gridCells).set({ status: 'pending', error: null, updatedAt: new Date() }).where(and(base, inArray(gridCells.id, add.map((c) => c.id))));
        cells = [...cells, ...add];
      }
    }
  }

  let skipped = Math.max(0, requested - cells.length);
  if (!cells.length) return { done: 0, failed: 0, skipped };

  // Manual-input columns: settle without the model.
  await settleManual(cells.filter((c) => manualCols.has(c.columnId)));
  const ai = cells.filter((c) => !manualCols.has(c.columnId));
  if (!ai.length) return { done, failed: 0, skipped };

  const byLevel = new Map<number, typeof ai>();
  for (const c of ai) {
    const l = levelOf.get(c.columnId) ?? 0;
    byLevel.set(l, [...(byLevel.get(l) ?? []), c]);
  }
  total = ai.length;
  for (const level of [...byLevel.keys()].sort((a, b) => a - b)) {
    await mapLimit(byLevel.get(level)!, hooks.concurrency ?? 12, async (c) => {
      if (!(await runCell(c))) skipped++;
      finished++;
      await hooks.progress?.(Math.round((finished / total) * 100));
    });
  }
  return { done, failed, skipped };
}

/**
 * Phase 11 — J (F6): cells left `running` by a job that died (worker restart, OOM, stalled job) are put back to
 * `pending`. Returns the grids that had such cells, so the caller can queue a run for each.
 */
export async function recoverStaleGridCells(
  staleMs: number, opts: { now?: Date; skipGridIds?: string[]; gridId?: string } = {},
): Promise<{ gridIds: string[]; cells: number }> {
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - staleMs);
  const rows = await getDb().update(gridCells).set({ status: 'pending', error: null, updatedAt: now })
    .where(and(eq(gridCells.status, 'running'), lt(gridCells.updatedAt, cutoff),
      opts.gridId ? eq(gridCells.gridId, opts.gridId) : undefined,
      opts.skipGridIds?.length ? notInArray(gridCells.gridId, opts.skipGridIds) : undefined))
    .returning({ gridId: gridCells.gridId });
  return { gridIds: [...new Set(rows.map((r) => r.gridId))], cells: rows.length };
}

/** Ids of the given cells that are verified or locked. */
export async function protectedCellIds(cellIds: string[]): Promise<Set<string>> {
  if (!cellIds.length) return new Set();
  const rows = await getDb().select({ id: gridCellMarks.cellId }).from(gridCellMarks)
    .where(and(inArray(gridCellMarks.cellId, cellIds), sql`(${gridCellMarks.verified} or ${gridCellMarks.locked})`));
  return new Set(rows.map((r) => r.id));
}

// ───────────────────────── Column type suggestion (B1) ─────────────────────────

const TYPE_SYSTEM = `You choose the answer type for one column of a legal review table, given the column's question.
Types: text (short free text), yes_no, date, duration (a length of time, e.g. a term or notice period), number, currency, classification (one of 2-8 categories; give options), list (several items), verbatim (the exact wording of a clause, quoted from the document).
Return ONLY JSON: {"type": "...", "options": ["..."], "reason": "<one short sentence>"}. options only for classification.`;

const SUGGESTABLE: GridColumnType[] = ['text', 'yes_no', 'date', 'duration', 'number', 'currency', 'classification', 'list', 'verbatim'];

export async function suggestColumnType(a: { workspaceId: string; userId?: string | null; prompt: string; title?: string }): Promise<ColumnTypeSuggestionDTO> {
  const fallback = suggestColumnTypeHeuristic(a.prompt, a.title);
  try {
    const settings = await loadSettings(a.workspaceId).catch(() => null);
    const res = await callLLM({
      task: 'grid_columns', tier: 'fast', model: modelFor('fast', settings?.allowedModelTiers), system: TYPE_SYSTEM,
      messages: [{ role: 'user', content: `${a.title ? `Column title: ${a.title}\n` : ''}Question: ${a.prompt}` }],
      maxTokens: 400, mock: { reply: fallback },
    }, { workspaceId: a.workspaceId, userId: a.userId ?? null, feature: 'grid' });
    const parsed = extractJson<{ type?: string; options?: unknown; reason?: string }>(res.text);
    const type = SUGGESTABLE.find((t) => t === parsed?.type);
    if (!type) return fallback;
    const options = type === 'classification' && Array.isArray(parsed?.options) ? parsed!.options.map(String).filter(Boolean).slice(0, 12) : undefined;
    if (type === 'classification' && (!options || options.length < 2)) return fallback;
    return { type, reason: String(parsed?.reason ?? fallback.reason).slice(0, 300), ...(options ? { options } : {}) };
  } catch {
    return fallback;
  }
}

// ───────────────────────── Natural-language table actions (B11) ─────────────────────────

export interface TableContext {
  name: string;
  columns: { id: string; title: string; type: GridColumnType; prompt: string; options: string[] | null }[];
  rowCount: number;
  /** A few rows for grounding: file name and column values by column title. */
  sample: { fileName: string; values: Record<string, string | null> }[];
}

const ACTIONS_SYSTEM = `You turn a reviewer's instruction into a plan of operations on a legal review table (rows are documents, columns are questions).
You never execute anything; the user confirms the plan first. Only propose operations the instruction asks for.

Return ONLY JSON: {"summary": "<one sentence>", "operations": [ ... ]}. Each operation is one of:
- {"op":"add_column","column":{"title":"...","prompt":"<question for each document>","type":"text|yes_no|date|duration|number|currency|classification|list|verbatim|manual","options":["..."],"dependsOn":["<column title>"]}}
- {"op":"remove_column","column":"<column title>"}
- {"op":"revise_column","column":"<column title>","title":"...","prompt":"...","type":"...","options":["..."]}
- {"op":"reclassify","column":"<classification column title>","options":["...","..."]}
- {"op":"bulk_edit_cells","column":"<column title>","where":<criteria>,"value":"<new value>"}
- {"op":"add_rows","where":{"fileNameContains":"...","docType":"..."}}  (adds project documents not yet in the table)
- {"op":"remove_rows","where":<criteria>}
- {"op":"flag_cells","column":"<column title>","where":<criteria>,"flag":"red|amber|green|blue|purple"|null}
- {"op":"assign_rows","where":<criteria>,"assignee":"<member email>"|null}
<criteria> is an object with any of: "fileNameContains", "column" (a column title) with "equals" | "contains" | "isEmpty", "flag", "verified", "starred". {} means every row.
Use the exact column titles given. Omit optional fields you do not need. At most ${GRID_ACTION_MAX_OPERATIONS} operations.`;

export async function planTableActions(a: {
  workspaceId: string; userId: string; instruction: string; table: TableContext;
}): Promise<TableActionPlan & { warnings: string[] }> {
  const heuristic = heuristicTableActions(a.instruction, a.table.columns);
  const settings = await loadSettings(a.workspaceId).catch(() => null);
  const table = `Table "${a.table.name}" with ${a.table.rowCount} documents.\nColumns:\n${a.table.columns.map((c) => `- ${c.title} (${c.type}${c.options?.length ? `: ${c.options.join(' | ')}` : ''}) — ${c.prompt}`).join('\n') || '(none)'}\n\nSample rows:\n${a.table.sample.map((r) => `- ${r.fileName}: ${Object.entries(r.values).map(([k, v]) => `${k} = ${v ?? '(blank)'}`).join('; ')}`).join('\n') || '(none)'}`;
  const res = await callLLM({
    task: 'grid_ask', tier: 'standard', model: modelFor('standard', settings?.allowedModelTiers), system: ACTIONS_SYSTEM,
    messages: [{ role: 'user', content: `${table}\n\nInstruction: ${a.instruction}` }],
    maxTokens: 3000, mock: { reply: heuristic },
  }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'grid' });
  return validateTablePlan(extractJson<unknown>(res.text));
}

/** Validates a model reply operation by operation; invalid operations are dropped with a warning. */
export function validateTablePlan(raw: unknown): TableActionPlan & { warnings: string[] } {
  const warnings: string[] = [];
  const obj = (raw && typeof raw === 'object' ? raw : {}) as { summary?: unknown; operations?: unknown };
  const list = Array.isArray(raw) ? raw : Array.isArray(obj.operations) ? obj.operations : [];
  const operations: TableOperation[] = [];
  for (const [i, op] of list.entries()) {
    if (operations.length >= GRID_ACTION_MAX_OPERATIONS) { warnings.push(`Only the first ${GRID_ACTION_MAX_OPERATIONS} operations are kept.`); break; }
    const parsed = TableOperationSchema.safeParse(op);
    if (parsed.success) operations.push(parsed.data);
    else warnings.push(`Operation ${i + 1} was not understood and was left out.`);
  }
  if (!operations.length) warnings.push('No table change could be derived from the instruction.');
  return { summary: typeof obj.summary === 'string' ? obj.summary.slice(0, 2000) : '', operations, warnings };
}

function critText(w: Record<string, unknown> | undefined): string {
  if (!w || !Object.keys(w).length) return 'all rows';
  const parts: string[] = [];
  if (w.fileNameContains) parts.push(`file name contains "${w.fileNameContains}"`);
  if (w.column) {
    if (w.equals !== undefined) parts.push(`${w.column} is "${w.equals}"`);
    else if (w.contains !== undefined) parts.push(`${w.column} contains "${w.contains}"`);
    else if (w.isEmpty !== undefined) parts.push(`${w.column} is ${w.isEmpty ? 'empty' : 'not empty'}`);
  }
  if (w.flag) parts.push(`flagged ${w.flag}`);
  if (w.verified !== undefined) parts.push(w.verified ? 'verified' : 'not verified');
  if (w.starred !== undefined) parts.push(w.starred ? 'starred' : 'not starred');
  if (w.docType) parts.push(`document type is "${w.docType}"`);
  return parts.length ? `rows where ${parts.join(' and ')}` : 'all rows';
}

/** One plain-English line per operation (shown before the user confirms). */
export function describeTableOperation(op: TableOperation): string {
  switch (op.op) {
    case 'add_column': return `Add a ${op.column.type} column "${op.column.title}": ${op.column.prompt}${op.column.dependsOn?.length ? ` (uses ${op.column.dependsOn.join(', ')})` : ''}`;
    case 'remove_column': return `Remove the column "${op.column}" and its answers`;
    case 'revise_column': return `Revise the column "${op.column}"${op.title ? `, renamed "${op.title}"` : ''}${op.prompt ? `, new question: ${op.prompt}` : ''}${op.type ? `, type ${op.type}` : ''} and re-run it`;
    case 'reclassify': return `Reclassify "${op.column}" into: ${op.options.join(', ')}`;
    case 'bulk_edit_cells': return `Set "${op.column}" to "${op.value}" for ${critText(op.where)}`;
    case 'add_rows': return `Add project documents not yet in the table (${critText(op.where)})`;
    case 'remove_rows': return `Remove ${critText(op.where)}`;
    case 'flag_cells': return op.flag ? `Flag "${op.column}" ${op.flag} for ${critText(op.where)}` : `Clear flags on "${op.column}" for ${critText(op.where)}`;
    case 'assign_rows': return op.assignee ? `Assign ${critText(op.where)} to ${op.assignee}` : `Unassign ${critText(op.where)}`;
  }
}

const FLAG_WORDS = ['red', 'amber', 'green', 'blue', 'purple'] as const;
const clean = (s: string) => s.trim().replace(/^["'“‘]|["'”’.]$/g, '').trim();

/**
 * Deterministic instruction parser (offline answer and test oracle). Understands simple English:
 * "add a column for X", "remove column X", "rename column X to Y", "reclassify X as A, B, C",
 * "flag X red where X is Y", "set X to V where Y is W", "remove rows where X is Y", "assign rows where … to a@b.c",
 * "add rows whose name contains Z". Clauses are split on ";", newlines and "then".
 */
export function heuristicTableActions(instruction: string, columns: { id: string; title: string }[]): TableActionPlan {
  const ops: TableOperation[] = [];
  const findCol = (s: string) => {
    const t = clean(s).toLowerCase().replace(/^the\s+/, '').replace(/\s+column$/, '');
    return columns.find((c) => c.title.toLowerCase() === t)?.title
      ?? columns.find((c) => t.includes(c.title.toLowerCase()) || c.title.toLowerCase().includes(t))?.title ?? clean(s);
  };
  const where = (s?: string): RowCriteria => {
    if (!s) return {};
    const fn = s.match(/(?:file ?name|name)\s+contains\s+(.+)/i);
    if (fn) return { fileNameContains: clean(fn[1]!) };
    if (/\bunverified|not verified\b/i.test(s)) return { verified: false };
    if (/\bverified\b/i.test(s)) return { verified: true };
    const empty = s.match(/(.+?)\s+is\s+(?:empty|blank|missing)/i);
    if (empty) return { column: findCol(empty[1]!), isEmpty: true };
    const has = s.match(/(.+?)\s+contains\s+(.+)/i);
    if (has) return { column: findCol(has[1]!), contains: clean(has[2]!) };
    const eq2 = s.match(/(.+?)\s+(?:is|=|equals)\s+(.+)/i);
    if (eq2) return { column: findCol(eq2[1]!), equals: clean(eq2[2]!) };
    return {};
  };
  for (const part of instruction.split(/;|\n|\bthen\b|\band also\b/i).map((p) => p.trim()).filter(Boolean)) {
    let m: RegExpMatchArray | null;
    if ((m = part.match(/^(?:please\s+)?add (?:a |an |another )?(?:new )?column (?:for |called |named |that asks |about )?(.+)$/i))) {
      const title = clean(m[1]!).replace(/^(?:the\s+)/i, '');
      const t = title.charAt(0).toUpperCase() + title.slice(1, 120);
      const s = suggestColumnTypeHeuristic(t);
      ops.push({ op: 'add_column', column: { title: t, prompt: /\?$/.test(t) ? t : `What is the ${title} in this document?`, type: s.type, ...(s.options ? { options: s.options } : {}) } });
    } else if ((m = part.match(/^(?:please\s+)?(?:remove|delete|drop) (?:the )?column (.+)$/i)) || (m = part.match(/^(?:please\s+)?(?:remove|delete|drop) (?:the )?(.+?) column$/i))) {
      ops.push({ op: 'remove_column', column: findCol(m[1]!) });
    } else if ((m = part.match(/^rename (?:the )?(?:column )?(.+?) (?:column )?to (.+)$/i))) {
      ops.push({ op: 'revise_column', column: findCol(m[1]!), title: clean(m[2]!).slice(0, 120) });
    } else if ((m = part.match(/^reclassify (?:the )?(.+?) (?:column )?(?:as|into) (.+)$/i))) {
      const options = m[2]!.split(/,|\bor\b|\band\b|\//).map(clean).filter(Boolean).slice(0, 20);
      if (options.length >= 2) ops.push({ op: 'reclassify', column: findCol(m[1]!), options });
    } else if ((m = part.match(/^(?:flag|mark|colou?r) (?:the )?(?:cells? (?:in |of )?)?(.+?) (red|amber|green|blue|purple)(?: (?:where|when|if) (.+))?$/i))) {
      ops.push({ op: 'flag_cells', column: findCol(m[1]!), flag: m[2]!.toLowerCase() as (typeof FLAG_WORDS)[number], where: where(m[3]) });
    } else if ((m = part.match(/^(?:clear|remove) (?:the )?flags? (?:on|from|in) (.+?)(?: (?:where|when|if) (.+))?$/i))) {
      ops.push({ op: 'flag_cells', column: findCol(m[1]!), flag: null, where: where(m[2]) });
    } else if ((m = part.match(/^set (.+?) to (.+?)(?: (?:where|when|if|for rows where) (.+))?$/i))) {
      ops.push({ op: 'bulk_edit_cells', column: findCol(m[1]!), value: clean(m[2]!), where: where(m[3]) });
    } else if ((m = part.match(/^(?:remove|delete) (?:all )?rows?(?: (?:where|whose|with|if) (.+))?$/i))) {
      const w = where(m[1]);
      if (Object.keys(w).length) ops.push({ op: 'remove_rows', where: w });
    } else if ((m = part.match(/^assign (?:all )?(?:the )?rows?(?: (?:where|whose|with) (.+?))? to (\S+@\S+)$/i))) {
      ops.push({ op: 'assign_rows', where: where(m[1]), assignee: clean(m[2]!) });
    } else if ((m = part.match(/^unassign (?:all )?(?:the )?rows?(?: (?:where|whose|with) (.+))?$/i))) {
      ops.push({ op: 'assign_rows', where: where(m[1]), assignee: null });
    } else if ((m = part.match(/^add (?:the )?(?:missing |new )?(?:rows|documents|files)(?: (?:where|whose|with) (?:file ?name|name) contains (.+))?$/i))) {
      ops.push({ op: 'add_rows', where: m[1] ? { fileNameContains: clean(m[1]) } : {} });
    }
  }
  return { summary: ops.length ? `${ops.length} change${ops.length === 1 ? '' : 's'} to the table` : 'No change recognised', operations: ops.slice(0, GRID_ACTION_MAX_OPERATIONS) };
}
