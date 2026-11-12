// Phase 7 — B: review grid helpers used by the cell runner (grid.ts) and the job / plan layer (grid-p7.ts).
// Pure functions are exported for unit tests. No imports from grid.ts (avoids a cycle).
import {
  and, asc, eq, files, getDb, gridCells, gridColumnConfigs, gridColumns, gridRowFiles, gridRows, gridSettings, inArray, sql,
} from '@edura/db';
import { GRID_ANSWER_LANGUAGE_NAMES, type ColumnTypeSuggestionDTO, type GridColumnType } from '@edura/shared';

/**
 * SQL guard: the grid cell (the unaliased "grid_cells" table of the statement) is neither verified nor locked.
 * Every write the runner makes is conditioned on it, so a run can never overwrite a protected cell, even when
 * the cell was verified or locked while it was running.
 */
export const cellNotProtected = () =>
  sql`not exists (select 1 from grid_cell_marks m where m.cell_id = "grid_cells"."id" and (m.verified or m.locked))`;

// ───────────────────────── Duration ─────────────────────────

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, eighteen: 18, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45,
  fifty: 50, sixty: 60, ninety: 90, hundred: 100, 'one hundred twenty': 120, 'one hundred eighty': 180, a: 1, an: 1, half: 0.5,
};
const UNIT_RE = '(business days?|calendar days?|working days?|days?|weeks?|months?|years?|hours?|quarters?)';

function unitName(raw: string, n: number): string {
  const u = raw.toLowerCase().replace(/s$/, '');
  return `${u}${n === 1 ? '' : 's'}`;
}
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

/** "three (3) years" → "3 years"; "P18M" → "18 months"; "30-day" → "30 days". Unparseable text is kept (trimmed). */
export function normalizeDuration(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  const iso = s.match(/^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/i);
  if (iso && (iso[1] || iso[2] || iso[3] || iso[4])) {
    const parts: string[] = [];
    if (iso[1]) parts.push(`${iso[1]} ${unitName('year', Number(iso[1]))}`);
    if (iso[2]) parts.push(`${iso[2]} ${unitName('month', Number(iso[2]))}`);
    if (iso[3]) parts.push(`${iso[3]} ${unitName('week', Number(iso[3]))}`);
    if (iso[4]) parts.push(`${iso[4]} ${unitName('day', Number(iso[4]))}`);
    return parts.join(' ');
  }
  const digits = s.match(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(?:\\(([^)]*)\\)\\s*)?-?\\s*${UNIT_RE}\\b`, 'i'));
  if (digits) {
    const n = Number(digits[1]!.replace(',', '.'));
    return `${fmt(n)} ${unitName(digits[3]!, n)}`;
  }
  const words = s.match(new RegExp(`\\b(${Object.keys(WORD_NUMBERS).sort((a, b) => b.length - a.length).join('|')})\\s*(?:\\((\\d+)\\)\\s*)?-?\\s*${UNIT_RE}\\b`, 'i'));
  if (words) {
    const n = words[2] ? Number(words[2]) : WORD_NUMBERS[words[1]!.toLowerCase()]!;
    return `${fmt(n)} ${unitName(words[3]!, n)}`;
  }
  return s.length > 200 ? s.slice(0, 200) : s;
}

// ───────────────────────── Verbatim ─────────────────────────

const QUOTE_MAP: Record<string, string> = { '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '–': '-', '—': '-', ' ': ' ' };

/** Normalised text plus, for each normalised char, its index in the original. */
function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    let ch = QUOTE_MAP[text[i]!] ?? text[i]!;
    if (/\s/.test(ch)) {
      if (lastSpace) continue;
      ch = ' '; lastSpace = true;
    } else lastSpace = false;
    norm += ch.toLowerCase();
    map.push(i);
  }
  return { norm, map };
}

/**
 * Finds `quote` in one of the texts, ignoring case, whitespace runs and typographic quote styles, and returns the
 * exact original wording from the document. Null when the quote is not in the document (paraphrase, ellipsis…).
 */
export function exactQuoteFrom(quote: string, texts: string[]): string | null {
  const q = normalizeWithMap(quote.trim().replace(/[.;,]+$/, '')).norm.trim();
  if (q.length < 3) return null;
  for (const t of texts) {
    const { norm, map } = normalizeWithMap(t);
    const at = norm.indexOf(q);
    if (at < 0) continue;
    return t.slice(map[at]!, map[at + q.length - 1]! + 1);
  }
  return null;
}

// ───────────────────────── Prompt context ─────────────────────────

/** Extra prompt text for table instructions and conditional-column answers. Empty when neither is set. */
export function p7CellContext(instructions?: string | null, deps?: { title: string; value: string | null }[]): string {
  let out = '';
  if (instructions?.trim()) out += `\n\n<table_instructions>\n${instructions.trim().slice(0, 4000)}\n</table_instructions>`;
  if (deps?.length) {
    out += `\n\n<answers_from_other_columns>\n${deps.map((d) => `- ${d.title}: ${d.value?.trim() ? d.value.trim().slice(0, 2000) : '(no answer)'}`).join('\n')}\n</answers_from_other_columns>\n(Use these answers for this document as context.)`;
  }
  return out;
}

/** Phase 8 — G: the instruction for a column's answer language, from grid_column_configs.metadata. */
const BLANK_LINE = '\n\n';
export function columnLanguageLine(metadata: unknown): string | null {
  const code = (metadata as { answerLanguage?: unknown } | null | undefined)?.answerLanguage;
  if (typeof code !== 'string' || !(code in GRID_ANSWER_LANGUAGE_NAMES)) return null;
  const name = GRID_ANSWER_LANGUAGE_NAMES[code as keyof typeof GRID_ANSWER_LANGUAGE_NAMES];
  return `Write this column's answer (value and rationale) in ${name}, whatever the document's language. Keep exact quotes in their original language.`;
}

export interface CellContext {
  instructions: string | null;
  groupFiles: { id: string; name: string }[];
  dependencies: { title: string; value: string | null }[];
}

/** Loads the Phase 7 context for a cell: grid instructions, grouped files of its row, answers of its column's dependencies. */
export async function loadCellContext(cellId: string): Promise<CellContext> {
  const db = getDb();
  const [cell] = await db.select({ gridId: gridCells.gridId, rowId: gridCells.rowId, columnId: gridCells.columnId, primaryFileId: gridRows.fileId })
    .from(gridCells).innerJoin(gridRows, eq(gridRows.id, gridCells.rowId)).where(eq(gridCells.id, cellId)).limit(1);
  if (!cell) return { instructions: null, groupFiles: [], dependencies: [] };
  const [settings, group, config] = await Promise.all([
    db.select({ instructions: gridSettings.instructions }).from(gridSettings).where(eq(gridSettings.gridId, cell.gridId)).limit(1),
    db.select({ id: files.id, name: files.name }).from(gridRowFiles).innerJoin(files, eq(files.id, gridRowFiles.fileId))
      .where(eq(gridRowFiles.rowId, cell.rowId)).orderBy(asc(gridRowFiles.ordinal), asc(gridRowFiles.createdAt)),
    db.select({ dependsOn: gridColumnConfigs.dependsOn, metadata: gridColumnConfigs.metadata }).from(gridColumnConfigs).where(eq(gridColumnConfigs.columnId, cell.columnId)).limit(1),
  ]);
  const depIds = (config[0]?.dependsOn ?? []).filter((d) => d !== cell.columnId);
  let dependencies: CellContext['dependencies'] = [];
  if (depIds.length) {
    const rows = await db.select({ title: gridColumns.title, ordinal: gridColumns.ordinal, value: gridCells.value, status: gridCells.status })
      .from(gridCells).innerJoin(gridColumns, eq(gridColumns.id, gridCells.columnId))
      .where(and(eq(gridCells.rowId, cell.rowId), inArray(gridCells.columnId, depIds)))
      .orderBy(asc(gridColumns.ordinal));
    dependencies = rows.map((r) => ({ title: r.title, value: r.status === 'done' || r.status === 'edited' ? r.value : null }));
  }
  // Phase 8 — G: per-column answer language (grid_column_configs.metadata.answerLanguage).
  const language = columnLanguageLine(config[0]?.metadata);
  return {
    instructions: [settings[0]?.instructions?.trim(), language].filter(Boolean).join(BLANK_LINE) || null,
    groupFiles: group.filter((g) => g.id !== cell.primaryFileId),
    dependencies,
  };
}

// ───────────────────────── Conditional column order ─────────────────────────

export class DependencyCycleError extends Error {
  constructor(public readonly columnIds: string[]) { super('Column dependencies form a cycle'); }
}

/**
 * Kahn's algorithm: column ids grouped into levels; every column runs after all columns it depends on.
 * Dependencies on unknown columns are ignored. Throws DependencyCycleError on a cycle.
 */
export function columnLevels(columns: { id: string; dependsOn: string[] }[]): string[][] {
  const ids = new Set(columns.map((c) => c.id));
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const c of columns) { indeg.set(c.id, 0); out.set(c.id, []); }
  for (const c of columns) {
    for (const d of new Set(c.dependsOn)) {
      if (!ids.has(d)) continue;
      if (d === c.id) throw new DependencyCycleError([c.id]);
      indeg.set(c.id, indeg.get(c.id)! + 1);
      out.get(d)!.push(c.id);
    }
  }
  const levels: string[][] = [];
  let frontier = columns.filter((c) => indeg.get(c.id) === 0).map((c) => c.id);
  let seen = 0;
  while (frontier.length) {
    levels.push(frontier);
    seen += frontier.length;
    const next: string[] = [];
    for (const id of frontier) {
      for (const n of out.get(id)!) {
        indeg.set(n, indeg.get(n)! - 1);
        if (indeg.get(n) === 0) next.push(n);
      }
    }
    frontier = next;
  }
  if (seen < columns.length) throw new DependencyCycleError(columns.filter((c) => indeg.get(c.id)! > 0).map((c) => c.id));
  return levels;
}

/** All columns that (transitively) depend on the given ones, excluding them. */
export function dependentsOf(columns: { id: string; dependsOn: string[] }[], start: string[]): string[] {
  const found = new Set<string>();
  const queue = [...start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const c of columns) {
      if (c.dependsOn.includes(cur) && !found.has(c.id) && !start.includes(c.id)) { found.add(c.id); queue.push(c.id); }
    }
  }
  return [...found];
}

// ───────────────────────── Column type suggestion (B1) ─────────────────────────

/** Deterministic type suggestion from the question wording; used as the offline answer and as a fallback. */
export function suggestColumnTypeHeuristic(prompt: string, title = ''): ColumnTypeSuggestionDTO {
  const q = `${title} ${prompt}`.toLowerCase();
  const r = (type: GridColumnType, reason: string, options?: string[]): ColumnTypeSuggestionDTO => ({ type, reason, ...(options ? { options } : {}) });
  if (/\b(quote|verbatim|exact (wording|words|language|text)|word for word|reproduce|copy the)\b/.test(q)) return r('verbatim', 'The question asks for the exact wording.');
  if (/\b(how long|duration|term of|length of|period|notice period|within how many|lasts?|tenor)\b/.test(q)) return r('duration', 'The question asks for a length of time.');
  if (/\b(when|what date|which date|dated?|effective date|expiry date|deadline)\b/.test(q)) return r('date', 'The question asks for a date.');
  if (/\b(how much|amount|price|fee|fees|cap|value of|consideration|payment of|cost)\b/.test(q)) return r('currency', 'The question asks for an amount of money.');
  if (/\b(how many|number of|count|percentage|percent|rate)\b/.test(q)) return r('number', 'The question asks for a number.');
  if (/^\s*(is|are|does|do|did|has|have|can|will|was|were|must|should)\b/.test(prompt.toLowerCase()) || /\b(whether|yes or no)\b/.test(q)) {
    return r('yes_no', 'The question can be answered yes or no.');
  }
  if (/\b(list|all the|which parties|who are|names of|each of)\b/.test(q)) return r('list', 'The question asks for several items.');
  const opts = q.match(/\b(?:classify|categori[sz]e|which type|what type|what kind)\b[^?]*?(?:as|into|:)\s*([^?]+)/);
  if (opts) {
    const options = opts[1]!.split(/,|\bor\b|\//).map((o) => o.trim().replace(/[.?]$/, '')).filter(Boolean).slice(0, 12)
      .map((o) => o.charAt(0).toUpperCase() + o.slice(1));
    if (options.length >= 2) return r('classification', 'The question sorts documents into categories.', options);
  }
  return r('text', 'A short free-text answer fits best.');
}
