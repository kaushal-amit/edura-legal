import { and, asc, eq, files, getDb, gridCells, gridColumns, gridRows, grids, inArray, ne, isNull, sql } from '@edura/db';
import { getFileChunks, getFileText, hybridSearch } from '@edura/retrieval';
import {
  GRID_COLUMN_TYPES, GridColumnInputSchema, VERDICTS,
  type Citation, type GridColumnInput, type GridColumnType, type ModelTier, type StreamEvent, type Verdict,
} from '@edura/shared';
import { buildCitations, CitationRegistry, formatCitable, MarkerStreamFilter, stripMarkers } from './citations.js';
import { loadSettings } from './context.js';
import { extractJson } from './json.js';
import { callLLM } from './llm/index.js';
import { GRID_ASK_SYSTEM, GRID_CELL_SYSTEM, GRID_COLUMNS_SYSTEM } from './prompts.js';
import { modelFor } from './routing.js';
import { verifyCitations } from './verify.js';
import { cellNotProtected, exactQuoteFrom, loadCellContext, normalizeDuration, p7CellContext } from './grid-p7-core.js';
import { withGridAttribution } from './cost-attribution-p8.js'; // Phase 8 — M
import { columnPartyPrompt, referencesOurParty, resolveContextParty, type ActingFor } from './party-p14.js'; // Phase 14 — P1

// ───────────────────────── Column proposals ─────────────────────────

export async function proposeGridColumns(a: { workspaceId: string; /** Phase 8 — G: null / omitted for standalone tables (then fileIds) */ projectId?: string | null; fileIds?: string[]; goal?: string }): Promise<GridColumnInput[]> {
  const db = getDb();
  const where = a.fileIds?.length
    ? and(eq(files.workspaceId, a.workspaceId), inArray(files.id, a.fileIds), isNull(files.deletedAt))
    : a.projectId ? and(eq(files.workspaceId, a.workspaceId), eq(files.projectId, a.projectId), eq(files.status, 'ready'), isNull(files.deletedAt))
      : sql`false`; // Phase 8 — G
  const sample = await db.select({ id: files.id, name: files.name, docType: files.docType, summary: files.summary })
    .from(files).where(where).orderBy(asc(files.createdAt)).limit(6);
  const excerpts = await Promise.all(sample.map(async (f) => {
    const chunks = await getFileChunks(f.id, { limit: 2 }).catch(() => []);
    const body = chunks.map((c) => c.text).join('\n').slice(0, 2500);
    return `<document name="${f.name}"${f.docType ? ` type="${f.docType}"` : ''}>\n${f.summary ? `Summary: ${f.summary}\n` : ''}${body}\n</document>`;
  }));
  const settings = await loadSettings(a.workspaceId).catch(() => null);
  const res = await callLLM({
    task: 'grid_columns', tier: 'fast', model: modelFor('fast', settings?.allowedModelTiers), system: GRID_COLUMNS_SYSTEM,
    messages: [{ role: 'user', content: `${a.goal ? `Review goal: ${a.goal}\n\n` : ''}Sample of the ${sample.length} documents:\n\n${excerpts.join('\n\n') || '(no documents processed yet)'}` }],
    maxTokens: 3000, mock: { goal: a.goal ?? '' },
  }, { workspaceId: a.workspaceId, feature: 'grid' });
  return parseColumns(res.text);
}

const DEFAULT_COLUMNS: GridColumnInput[] = [
  { title: 'Document type', prompt: 'What type of document is this?', type: 'text' },
  { title: 'Parties', prompt: 'Who are the parties?', type: 'list' },
  { title: 'Effective date', prompt: 'What is the effective date?', type: 'date' },
  { title: 'Governing law', prompt: 'Which law governs this document?', type: 'text' },
];

export function parseColumns(text: string): GridColumnInput[] {
  const raw = extractJson<unknown>(text);
  const arr = Array.isArray(raw) ? raw : (raw as { columns?: unknown[] } | null)?.columns ?? [];
  const out: GridColumnInput[] = [];
  for (const c of arr as Record<string, unknown>[]) {
    const type = (GRID_COLUMN_TYPES as readonly string[]).includes(String(c?.type)) && String(c.type) !== 'manual' ? String(c.type) : 'text';
    const candidate = {
      title: String(c?.title ?? '').slice(0, 120),
      prompt: String(c?.prompt ?? c?.title ?? '').slice(0, 4000),
      type,
      ...(type === 'classification' && Array.isArray(c?.options) && c.options.length ? { options: c.options.map(String).slice(0, 12) } : {}),
    };
    const parsed = GridColumnInputSchema.safeParse(candidate);
    if (parsed.success) out.push(parsed.data);
  }
  return (out.length >= 2 ? out : DEFAULT_COLUMNS).slice(0, 8);
}

// ───────────────────────── Cells ─────────────────────────

export interface CellColumn { title: string; prompt: string; type: GridColumnType; options?: string[] | null; referenceFileId?: string | null }
export interface CellResult { value: string | null; verdict: Verdict | null; rationale: string; citations: Citation[]; /** Phase 7 — B: not written (protected, edited or manual). */ skipped?: boolean }

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Coerce a raw model value into the column's type. */
export function normalizeCellValue(type: GridColumnType, raw: unknown, options?: string[] | null): string | null {
  if (raw === null || raw === undefined) return null;
  let v = stripMarkers(Array.isArray(raw) ? raw.map(String).join('; ') : String(raw)).trim();
  if (!v || /^(null|n\/a|none|not (stated|found|specified)|unknown)$/i.test(v)) return null;
  switch (type) {
    case 'yes_no': {
      if (/^(yes|y|true)\b/i.test(v)) return 'Yes';
      if (/^(no|n|false)\b/i.test(v)) return 'No';
      return v.length <= 40 ? v : v.slice(0, 40);
    }
    case 'date': {
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
      const us = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
      const dm = v.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})/);
      const md = v.match(/([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
      const pick = (d: string, m: string, y: string) => {
        const mi = MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3)));
        return mi >= 0 ? `${y}-${String(mi + 1).padStart(2, '0')}-${d.padStart(2, '0')}` : null;
      };
      return (dm && pick(dm[1]!, dm[2]!, dm[3]!)) || (md && pick(md[2]!, md[1]!, md[3]!)) || v;
    }
    case 'number': {
      const m = v.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
      return m ? m[0] : v;
    }
    case 'currency':
      return v.replace(/\s+/g, ' ');
    case 'classification': {
      if (!options?.length) return v;
      const exact = options.find((o) => o.toLowerCase() === v.toLowerCase());
      if (exact) return exact;
      const partial = options.find((o) => v.toLowerCase().includes(o.toLowerCase()) || o.toLowerCase().includes(v.toLowerCase()));
      return partial ?? v;
    }
    case 'duration':
      return normalizeDuration(v);
    case 'verbatim':
      return v.replace(/^["“'‘]+|["”'’]+$/g, '').trim() || null;
    case 'manual':
      return v.length > 10_000 ? v.slice(0, 10_000) : v;
    case 'list':
      return v.split(/\s*(?:;|\n|•|•)\s*/).map((s) => s.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean).join('; ');
    default:
      return v.length > 2000 ? v.slice(0, 2000) : v;
  }
}

/** Answer one column for one document (retrieval within the file + optional reference file). */
export async function analyzeCell(a: {
  workspaceId: string; userId?: string | null; fileId: string; fileName: string; column: CellColumn;
  allowed?: ModelTier[]; tier?: ModelTier; feature?: string;
  /** Phase 7 — B: extra files grouped into the row, table instructions, answers of the columns this one depends on. */
  groupFiles?: { id: string; name: string }[]; instructions?: string | null; dependencies?: { title: string; value: string | null }[];
  /** Phase 14 — P1: the party a column about "our party" is read for (null = not stated). */
  party?: ActingFor | null;
}): Promise<CellResult> {
  const registry = new CitationRegistry();
  const partyPrefix = a.party !== undefined ? columnPartyPrompt(a.party) : ''; // Phase 14 — P1
  const query = `${a.column.title}: ${a.column.prompt}`;
  const group = a.groupFiles ?? [];
  const fileIds = [a.fileId, ...group.map((g) => g.id)];
  let chunks = await hybridSearch({ workspaceId: a.workspaceId, query, fileIds, k: group.length ? 12 : 8 });
  if (!chunks.length) chunks = (await Promise.all(fileIds.map((f) => getFileChunks(f, { limit: group.length ? 3 : 6 }).catch(() => [])))).flat();
  const items = chunks.map((c) => registry.addChunk(c));

  let reference = '';
  if (a.column.referenceFileId) {
    const ref = await getFileText(a.column.referenceFileId).catch(() => null);
    if (ref?.text) reference = `\n\n<reference_document>\n${ref.text.slice(0, 20_000)}\n</reference_document>\n(The reference document is context for comparison, e.g. a playbook or standard form. Cite only passages from the reviewed document.)`;
  }
  const tier = a.tier ?? 'standard';
  const usage = { workspaceId: a.workspaceId, userId: a.userId ?? null, feature: a.feature ?? 'grid' };
  const res = await callLLM({
    task: 'grid_cell', tier, model: modelFor(tier, a.allowed), system: GRID_CELL_SYSTEM,
    messages: [{
      role: 'user',
      content: `${partyPrefix}Document: ${a.fileName}${group.length ? `\nGrouped with: ${group.map((g) => g.name).join('; ')} (treat the group as one record)` : ''}${p7CellContext(a.instructions, a.dependencies)}\n\nColumn: ${a.column.title}\nType: ${a.column.type}${a.column.options?.length ? `\nOptions: ${a.column.options.join(' | ')}` : ''}\nQuestion: ${a.column.prompt}${reference}\n\nPassages from the document:\n\n${items.map((i) => formatCitable(i)).join('\n\n') || '(no text extracted)'}`,
    }],
    maxTokens: 4000, mock: { column: a.column, query }, jsonSchema: GRID_CELL_SCHEMA,
  }, usage);
  const parsed = extractJson<{ value?: unknown; verdict?: string; rationale?: string }>(res.text);
  const rationaleRaw = parsed?.rationale ? String(parsed.rationale) : res.text.trim();
  const valueRaw = parsed ? parsed.value : null;
  const verdict = (VERDICTS as readonly string[]).includes(String(parsed?.verdict)) ? (parsed!.verdict as Verdict) : null;

  // Citations may appear in the rationale (and occasionally the value).
  const build = buildCitations(`${rationaleRaw}\n${typeof valueRaw === 'string' ? valueRaw : ''}`, registry);
  const citations = build.citations.length
    ? await verifyCitations(build, registry, { allowed: a.allowed, usage })
    : [];
  const rationale = buildCitations(rationaleRaw, registry).text;
  let value = normalizeCellValue(a.column.type, valueRaw, a.column.options);
  if (a.column.type === 'verbatim' && value) {
    // Exact-quote columns never show paraphrase: an answer that is not in the document is discarded.
    const exact = exactQuoteFrom(value, chunks.map((c) => c.text));
    if (!exact) {
      return { value: null, verdict: 'caution', rationale: `The proposed quote could not be found word for word in the document, so it was discarded. ${rationale}`.trim(), citations };
    }
    value = exact;
  }
  return {
    value,
    verdict: verdict ?? (valueRaw == null ? 'caution' : 'neutral'),
    rationale,
    citations,
  };
}

/** Structured-output schema for a cell reply (mirrors GRID_CELL_SYSTEM), so the JSON always parses. */
const GRID_CELL_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    value: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    verdict: { type: 'string', enum: [...VERDICTS] },
    rationale: { type: 'string' },
  },
  required: ['value', 'verdict', 'rationale'],
  additionalProperties: false,
};

/** Run one grid cell: loads the row's file and the column, runs the analysis, persists the result. */
/**
 * Phase 11 — J (F7): `claimedAt` is the `updated_at` the caller wrote when it atomically claimed the cell
 * (pending → running, see runGridJob). The cell is then not claimed again here, and the answer is saved only while
 * that claim still holds (status running, updated_at unchanged), so a job whose claim was taken over (stale-cell
 * recovery, a re-run) never overwrites the newer answer.
 */
export async function runGridCell(cellId: string, opts: { claimedAt?: Date } = {}): Promise<CellResult> {
  // Phase 8 — M: attribute the cell's model calls to the grid's matter.
  const [g] = await getDb().select({ gridId: gridCells.gridId }).from(gridCells).where(eq(gridCells.id, cellId)).limit(1);
  return g ? withGridAttribution(g.gridId, () => runGridCellInner(cellId, opts)) : runGridCellInner(cellId, opts);
}

async function runGridCellInner(cellId: string, opts: { claimedAt?: Date } = {}): Promise<CellResult> {
  const db = getDb();
  const [row] = await db.select({ cell: gridCells, column: gridColumns, grid: grids, fileId: gridRows.fileId, fileName: files.name })
    .from(gridCells)
    .innerJoin(gridColumns, eq(gridColumns.id, gridCells.columnId))
    .innerJoin(gridRows, eq(gridRows.id, gridCells.rowId))
    .innerJoin(grids, eq(grids.id, gridCells.gridId))
    .innerJoin(files, eq(files.id, gridRows.fileId))
    .where(eq(gridCells.id, cellId));
  if (!row) throw new Error(`Grid cell ${cellId} not found`);
  // Phase 7 — B: verified / locked cells are never overwritten; manual columns are never sent to the model.
  const writable = opts.claimedAt
    ? and(eq(gridCells.id, cellId), eq(gridCells.status, 'running'), eq(gridCells.updatedAt, opts.claimedAt), cellNotProtected())
    : and(eq(gridCells.id, cellId), ne(gridCells.status, 'edited'), cellNotProtected());
  if (row.column.type === 'manual') {
    await db.update(gridCells).set({ status: 'done', error: null, updatedAt: new Date() })
      .where(and(writable, inArray(gridCells.status, ['pending', 'running', 'error'])));
    return { value: row.cell.value, verdict: row.cell.verdict, rationale: row.cell.rationale ?? '', citations: row.cell.citations ?? [] };
  }
  const claimed = opts.claimedAt
    ? await db.select({ id: gridCells.id }).from(gridCells).where(writable)
    : await db.update(gridCells).set({ status: 'running', error: null, updatedAt: new Date() }).where(writable).returning({ id: gridCells.id });
  if (!claimed.length) {
    return { value: row.cell.value, verdict: row.cell.verdict, rationale: row.cell.rationale ?? '', citations: row.cell.citations ?? [], skipped: true };
  }
  try {
    const settings = await loadSettings(row.grid.workspaceId);
    const ctx = await loadCellContext(cellId);
    // Phase 14 — P1: a column that refers to "our party" is read for the contract's / matter's / workspace's party.
    const party = referencesOurParty(`${row.column.title} ${row.column.prompt}`)
      ? (await resolveContextParty({ workspaceId: row.grid.workspaceId, fileIds: [row.fileId], projectIds: row.grid.projectId ? [row.grid.projectId] : [] })
        .catch(() => ({ actingFor: null }))).actingFor
      : undefined;
    const result = await analyzeCell({
      party,
      workspaceId: row.grid.workspaceId, userId: row.grid.ownerId, fileId: row.fileId, fileName: row.fileName,
      column: { title: row.column.title, prompt: row.column.prompt, type: row.column.type, options: row.column.options, referenceFileId: row.column.referenceFileId },
      allowed: settings.allowedModelTiers,
      groupFiles: ctx.groupFiles, instructions: ctx.instructions, dependencies: ctx.dependencies,
    });
    const saved = await db.update(gridCells).set({
      status: 'done', value: result.value, verdict: result.verdict, rationale: result.rationale,
      citations: result.citations, error: null, updatedAt: new Date(),
    }).where(writable).returning({ id: gridCells.id });
    return saved.length ? result : { ...result, skipped: true };
  } catch (err) {
    await db.update(gridCells).set({ status: 'error', error: err instanceof Error ? err.message.slice(0, 1000) : 'Cell failed', updatedAt: new Date() })
      .where(writable);
    throw err;
  }
}

// ───────────────────────── Ask the grid ─────────────────────────

const ASK_TABLE_CHAR_BUDGET = 80_000;

/** Answer a question over the grid's cell values, citing the sources behind the cells. Streams events. */
export async function askGrid(a: { gridId: string; question: string; emit: (e: StreamEvent) => void }): Promise<void> {
  return withGridAttribution(a.gridId, () => askGridInner(a)); // Phase 8 — M
}

async function askGridInner(a: { gridId: string; question: string; emit: (e: StreamEvent) => void }): Promise<void> {
  const { emit } = a;
  const db = getDb();
  const [grid] = await db.select().from(grids).where(eq(grids.id, a.gridId));
  if (!grid) { emit({ type: 'error', message: 'Grid not found' }); return; }
  const messageId = `grid-ask-${a.gridId}-${Date.now()}`;
  try {
    const settings = await loadSettings(grid.workspaceId);
    const allowed = settings.allowedModelTiers;
    const model = modelFor('standard', allowed);
    emit({ type: 'message.start', messageId, model });
    emit({ type: 'status', label: 'Reading the grid' });

    const cols = await db.select().from(gridColumns).where(eq(gridColumns.gridId, grid.id)).orderBy(asc(gridColumns.ordinal));
    const rows = await db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileName: files.name })
      .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId)).where(and(eq(gridRows.gridId, grid.id), isNull(files.deletedAt))).orderBy(asc(gridRows.ordinal));
    const cells = await db.select().from(gridCells).where(eq(gridCells.gridId, grid.id));
    const byKey = new Map(cells.map((c) => [`${c.rowId}:${c.columnId}`, c]));

    const registry = new CitationRegistry();
    const lines: string[] = [];
    let used = 0; let truncated = false;
    for (const r of rows) {
      const parts: string[] = [];
      for (const c of cols) {
        const cell = byKey.get(`${r.id}:${c.id}`);
        if (!cell || (cell.status !== 'done' && cell.status !== 'edited')) { parts.push(`  - ${c.title}: (not available)`); continue; }
        const markers = (cell.citations ?? []).map((cit) => `[[c:${registry.addTarget(cit.target, cit.quote).index}]]`).join('');
        parts.push(`  - ${c.title}: ${cell.value ?? '(blank)'}${cell.status === 'edited' ? ' (edited by reviewer)' : ''}${markers ? ' ' + markers : ''}`);
      }
      const block = `- Document: ${r.fileName}\n${parts.join('\n')}`;
      if (used + block.length > ASK_TABLE_CHAR_BUDGET) { truncated = true; break; }
      used += block.length; lines.push(block);
    }
    const sourcesBlock = registry.all().map((i) => formatCitable(i, 600)).join('\n\n');
    const prompt = `Review table "${grid.name}" (${rows.length} documents × ${cols.length} columns${truncated ? '; truncated to fit, say so if it matters' : ''}).\nColumns: ${cols.map((c) => `${c.title} (${c.type}) — ${c.prompt}`).join('; ')}\n\n<table>\n${lines.join('\n')}\n</table>\n\nPassages behind the cells:\n\n${sourcesBlock || '(none)'}\n\nQuestion: ${a.question}`;

    const filter = new MarkerStreamFilter((n) => registry.has(n));
    const usage = { workspaceId: grid.workspaceId, userId: grid.ownerId, feature: 'grid' };
    const res = await callLLM({
      task: 'grid_ask', tier: 'standard', model, system: GRID_ASK_SYSTEM,
      messages: [{ role: 'user', content: prompt }], maxTokens: 8000,
      onText: (d) => { const t = filter.push(d); if (t) emit({ type: 'text.delta', text: t }); },
      mock: { query: a.question },
    }, usage);
    const tail = filter.flush();
    if (tail) emit({ type: 'text.delta', text: tail });
    emit({ type: 'output.kind', kind: 'answer' });

    const build = buildCitations(res.text, registry);
    if (build.citations.length) {
      emit({ type: 'status', label: 'Verifying citations' });
      const verified = await verifyCitations(build, registry, { allowed, usage });
      for (const c of verified) emit({ type: 'citation', citation: c });
    }
    emit({ type: 'message.done', messageId, usage: res.usage });
  } catch (err) {
    emit({ type: 'error', message: err instanceof Error ? err.message : 'Grid question failed' });
    emit({ type: 'message.done', messageId });
  }
}
