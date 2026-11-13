// Excel row insert / delete on the OOXML parts. Rows below the change move; every reference that points at a moved row is
// updated: formulas (all sheets, other sheets' qualified references), shared formulas (expanded first), array formulas,
// merged cells, defined names (print areas included), tables (ListObjects), the sheet's auto-filter, conditional
// formatting and data validation ranges and formulas, hyperlinks, and chart series references. Anything that cannot be
// updated safely (drawings and comments anchored to rows, pivot tables, row page breaks, x14 extension lists, INDIRECT
// formulas, external links, formulas that would end up as #REF!, a deleted table header) makes the whole edit refuse with a
// RowEditError, and the file is left as it was.
import type JSZip from 'jszip';

export class RowEditError extends Error {}

/** insert: rows >= `at` move down by one (a new row appears at `at`). delete: row `at` is removed, rows below move up. */
export type RowOp = { kind: 'insert' | 'delete'; at: number; sheet: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const colNum = (col: string) => [...col.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colName = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** New [start, end] rows of a range after the operation, or null when the range disappears. */
export function shiftRows(s: number, e: number, op: Pick<RowOp, 'kind' | 'at'>): [number, number] | null {
  if (op.kind === 'insert') return [s >= op.at ? s + 1 : s, e >= op.at ? e + 1 : e];
  if (s === e && s === op.at) return null;
  return [s > op.at ? s - 1 : s, e >= op.at ? e - 1 : e];
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/;
const ROWONLY = /^(\$?)(\d+)$/;

/** Shifts a plain reference text ("A1", "$A$1:B5", "3:5"); null when it no longer exists. */
export function shiftRefText(text: string, op: Pick<RowOp, 'kind' | 'at'>): string | null {
  const parts = text.split(':');
  if (parts.length > 2) return text;
  const rows: number[] = [];
  for (const p of parts) { const m = CELL.exec(p) ?? ROWONLY.exec(p); if (!m) return text; rows.push(Number(m[m.length - 1])); }
  const r = shiftRows(rows[0]!, rows[parts.length - 1]!, op);
  if (!r) return null;
  const out = parts.map((p, i) => {
    const row = i === 0 ? r[0] : r[1];
    const c = CELL.exec(p);
    if (c) return `${c[1]}${c[2]}${c[3]}${row}`;
    const rr = ROWONLY.exec(p)!;
    return `${rr[1]}${row}`;
  });
  // A single reference stays a single reference (it either moved or went away).
  return parts.length === 1 ? out[0]! : out.join(':');
}

const sqrefShift = (text: string, op: Pick<RowOp, 'kind' | 'at'>): string => text.split(/\s+/).filter(Boolean).map((r) => shiftRefText(r, op)).filter((x): x is string => x !== null).join(' ');

/** Tokens of a formula: string literal | [bracketed] | (sheet!)reference. */
const FORMULA_TOKEN = /("(?:[^"]|"")*")|(\[[^\]]*\])|(?<![A-Za-z0-9_.$'])((?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!)?(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?\d+:\$?\d+)(?![A-Za-z0-9_(!.])/g;

const unquote = (p: string) => (p.startsWith("'") ? p.slice(1, -1).replace(/''/g, "'") : p);

export interface ShiftContext { broken: string[] }

/**
 * Updates the references of a formula for `op`. `own` is the sheet the formula lives in ('' for defined names, whose
 * references are always qualified). References to other sheets are left alone.
 */
export function shiftFormula(formula: string, op: Pick<RowOp, 'kind' | 'at' | 'sheet'>, own: string, ctx?: ShiftContext): string {
  if (/\bINDIRECT\s*\(/i.test(formula)) throw new RowEditError('A formula uses INDIRECT, whose references cannot be updated safely');
  if (/\[\d+\]/.test(formula)) throw new RowEditError('A formula refers to another workbook, which cannot be updated');
  return formula.replace(FORMULA_TOKEN, (whole, str, bracket, prefix: string | undefined, ref: string) => {
    if (str || bracket) return whole;
    const target = prefix ? same(unquote(prefix.slice(0, -1)), op.sheet) : own !== '' && same(own, op.sheet);
    if (!target) return whole;
    const next = shiftRefText(ref, op);
    if (next === null) { ctx?.broken.push(whole); return `${prefix ?? ''}#REF!`; }
    return `${prefix ?? ''}${next}`;
  });
}

/** Moves the relative references of a formula by (dRow, dCol): used to expand shared formulas. */
export function translateFormula(formula: string, dRow: number, dCol: number): string {
  return formula.replace(FORMULA_TOKEN, (whole, str, bracket, prefix: string | undefined, ref: string) => {
    if (str || bracket) return whole;
    const mv = (p: string) => {
      const c = CELL.exec(p);
      if (c) return `${c[1]}${c[1] ? c[2] : colName(colNum(c[2]!) + dCol)}${c[3]}${c[3] ? c[4] : Number(c[4]) + dRow}`;
      const r = ROWONLY.exec(p)!;
      return r[1] ? p : String(Number(r[2]) + dRow);
    };
    return `${prefix ?? ''}${ref.split(':').map(mv).join(':')}`;
  });
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const withAttr = (tag: string, name: string, value: string) => (new RegExp(`\\b${name}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`\\b${name}="[^"]*"`), `${name}="${value}"`) : tag.replace(/^<(\w+)/, `<$1 ${name}="${value}"`));

/** Expands shared formulas of a sheet into ordinary ones (the children are translated from the master). */
export function expandSharedFormulas(xml: string): string {
  const masters = new Map<string, { formula: string; row: number; col: number }>();
  for (const m of xml.matchAll(/<c\b[^>]*\br="([A-Z]+)(\d+)"[^>]*>\s*<f\b[^>]*\bt="shared"[^>]*\bsi="(\d+)"[^>]*>([^<]+)<\/f>/g)) masters.set(m[3]!, { formula: decode(m[4]!), row: Number(m[2]), col: colNum(m[1]!) });
  if (!masters.size && !/t="shared"/.test(xml)) return xml;
  return xml.replace(/(<c\b[^>]*\br="([A-Z]+)(\d+)"[^>]*>\s*)<f\b([^>]*\bt="shared"[^>]*)(?:\/>|>([^<]*)<\/f>)/g, (_m, head: string, col: string, row: string, fattrs: string) => {
    const si = /\bsi="(\d+)"/.exec(fattrs)?.[1];
    const master = si ? masters.get(si) : undefined;
    if (!master) throw new RowEditError('A shared formula has no master cell');
    const text = translateFormula(master.formula, Number(row) - master.row, colNum(col) - master.col);
    return `${head}<f>${encode(text)}</f>`;
  });
}

/** The workbook parts that matter for a row change, with copy-on-write so a refused edit leaves the zip untouched. */
class Draft {
  private changed = new Map<string, string>();
  constructor(private zip: JSZip) {}
  async read(path: string): Promise<string | null> {
    if (this.changed.has(path)) return this.changed.get(path)!;
    const f = this.zip.file(path);
    return f ? f.async('string') : null;
  }
  write(path: string, xml: string) { this.changed.set(path, xml); }
  list(re: RegExp): string[] { return Object.keys(this.zip.files).filter((n) => re.test(n)); }
  flush() { for (const [p, x] of this.changed) this.zip.file(p, x); }
}

export interface RowEditInput {
  zip: JSZip;
  /** Sheet display name → part path. */
  sheets: Map<string, string>;
  op: RowOp;
  /** Values of the new row (insert only), tab-separated in the model's text; `startCol` is the first column (1 = A). */
  newRow?: { values: string[]; startCol: number; cellXml: (ref: string, style: string | null, value: string) => string };
  /** Earlier operations of the same change set (original coordinates): new formulas are translated through them. */
  history: RowOp[];
}

const relsPath = (sheetPath: string) => sheetPath.replace(/([^/]+)$/, '_rels/$1.rels');
const resolveRel = (from: string, target: string) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
  return parts.join('/');
};

/** Applies one row operation to the whole workbook. Throws RowEditError (nothing written) when it cannot be done safely. */
export async function applyRowOp(a: RowEditInput): Promise<void> {
  const { op } = a;
  const sheetPath = a.sheets.get(op.sheet);
  if (!sheetPath) throw new RowEditError(`Sheet "${op.sheet}" not found`);
  const d = new Draft(a.zip);
  const ctx: ShiftContext = { broken: [] };

  // ── refusals that depend on parts we cannot move ──
  const original = (await d.read(sheetPath))!;
  if (/<drawing\b|<legacyDrawing\b|<picture\b/.test(original)) throw new RowEditError('The sheet has charts, images or comments anchored to rows, which cannot be moved safely');
  if (/<rowBreaks\b/.test(original)) throw new RowEditError('The sheet has manual page breaks, which cannot be moved safely');
  if (/<x14:(conditionalFormatting|dataValidation|sparklineGroup)|<xm:sqref/.test(original)) throw new RowEditError('The sheet has extended conditional formatting, validation or sparklines, which cannot be moved safely');
  for (const p of d.list(/^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/)) {
    const x = (await d.read(p))!;
    if (new RegExp(`worksheetSource[^>]*\\bsheet="${op.sheet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')}"`, 'i').test(x)) throw new RowEditError('A pivot table is built on this sheet, which cannot be updated');
  }
  const sheetRels = await d.read(relsPath(sheetPath));
  if (sheetRels && /relationships\/(comments|vmlDrawing|drawing|pivotTable)"/.test(sheetRels)) throw new RowEditError('The sheet has comments, drawings or pivot tables, which cannot be moved safely');

  const rowsOf = (xml: string) => [...xml.matchAll(/<row\b[^>]*?\br="(\d+)"/g)].map((m) => Number(m[1]));
  if (op.kind === 'insert' && Math.max(0, ...rowsOf(original)) >= 1_048_576) throw new RowEditError('The sheet is full: no row can be inserted');

  // ── every worksheet: formulas, (target sheet) rows, ranges ──
  for (const [name, path] of a.sheets) {
    let xml = (await d.read(path))!;
    const isTarget = path === sheetPath;
    xml = expandSharedFormulas(xml);
    // The deleted row's own formulas disappear with it: they must not count as broken references.
    if (isTarget && op.kind === 'delete') xml = xml.replace(new RegExp(`<row\\b[^>]*?\\br="${op.at}"[^>]*?(?:/>|>[\\s\\S]*?</row>)`), '');
    if (/<f\b[^>]*\bt="dataTable"/.test(xml) && isTarget) throw new RowEditError('The sheet has a data table, which cannot be moved safely');
    const fix = (_m: string, open: string, text: string, close: string) => `${open}${encode(shiftFormula(decode(text), op, name, ctx))}${close}`;
    // Formulas (an array formula's own range is handled below).
    xml = xml.replace(/(<f\b[^>]*>)([^<]+)(<\/f>)/g, (m, open: string, text: string, close: string) => {
      if (isTarget && /\bt="array"/.test(open)) {
        const ref = attr(open, 'ref');
        if (ref) {
          const [s, e] = ref.split(':').map((p) => Number(/(\d+)$/.exec(p)![1]));
          if (op.kind === 'delete' ? (op.at >= s! && op.at <= (e ?? s!)) : (op.at > s! && op.at <= (e ?? s!))) throw new RowEditError('An array formula spans the row; arrays cannot be split');
          const next = shiftRefText(ref, op);
          if (next) open = withAttr(open, 'ref', next);
        }
      }
      return fix(m, open, text, close);
    });
    if (isTarget) xml = await shiftTargetSheet(xml, a, d, sheetPath, ctx);
    xml = xml.replace(/(<(?:formula|formula1|formula2)>)([^<]*)(<\/(?:formula|formula1|formula2)>)/g, fix);
    d.write(path, xml);
  }

  // ── defined names ──
  const wbPath = 'xl/workbook.xml';
  const wb = await d.read(wbPath);
  if (wb) d.write(wbPath, wb.replace(/(<definedName\b[^>]*>)([^<]*)(<\/definedName>)/g, (_m, open: string, text: string, close: string) => `${open}${encode(shiftFormula(decode(text), op, '', ctx))}${close}`));

  // ── charts that plot this sheet ──
  for (const p of d.list(/^xl\/charts\/chart\d+\.xml$/)) {
    const x = (await d.read(p))!;
    d.write(p, x.replace(/(<c:f>)([^<]*)(<\/c:f>)/g, (_m, open: string, text: string, close: string) => `${open}${encode(shiftFormula(decode(text), op, '', ctx))}${close}`));
  }

  // ── tables on the sheet ──
  const tablePaths = [...(sheetRels?.matchAll(/<Relationship\b[^>]*relationships\/table"[^>]*>/g) ?? [])].map((m) => resolveRel(sheetPath, attr(m[0], 'Target') ?? '')).filter(Boolean);
  for (const tp of tablePaths) {
    const x = await d.read(tp);
    if (!x) continue;
    const tag = /<table\b[^>]*>/.exec(x)![0];
    const ref = attr(tag, 'ref');
    if (!ref) continue;
    const [r1, r2] = ref.split(':'); const s = Number(/(\d+)$/.exec(r1!)![1]); const e = Number(/(\d+)$/.exec(r2 ?? r1!)![1]);
    const header = Number(attr(tag, 'headerRowCount') ?? 1); const totals = Number(attr(tag, 'totalsRowCount') ?? 0);
    let range: [number, number] | null;
    if (op.kind === 'delete') {
      if (header && op.at === s) throw new RowEditError('This would delete a table header row');
      range = shiftRows(s, e, op);
      if (range && range[1] - range[0] + 1 <= header + totals) throw new RowEditError('This would delete the last data row of a table');
    } else if (op.at === e + 1 && !totals) range = [s, e + 1]; // inserted right under a table: the table grows with it
    else range = shiftRows(s, e, op);
    if (!range) throw new RowEditError('This would delete a table');
    const text = (row: number, ends: string) => ends.replace(/\d+$/, String(row));
    const next = `${text(range[0], r1!)}:${text(range[1], r2 ?? r1!)}`;
    let out = x.replace(/(<table\b[^>]*?\bref=")[^"]*(")/, `$1${next}$2`);
    out = out.replace(/(<autoFilter\b[^>]*?\bref=")[^"]*(")/, `$1${text(range[0], r1!)}:${text(range[1] - totals, r2 ?? r1!)}$2`);
    d.write(tp, out);
  }

  if (ctx.broken.length) {
    const shown = [...new Set(ctx.broken)].slice(0, 3).join(', ');
    throw new RowEditError(`Deleting row ${op.at} would leave formulas, names or rules that point at it (${shown}) as #REF!`);
  }
  d.flush();
}

/** Rows, cells, merged cells, auto-filter, conditional formatting, data validation, hyperlinks of the sheet being changed. */
async function shiftTargetSheet(xml: string, a: RowEditInput, _d: Draft, _path: string, _ctx: ShiftContext): Promise<string> {
  const { op } = a;
  const moves = (r: number) => (op.kind === 'insert' ? r >= op.at : r > op.at);
  const delta = op.kind === 'insert' ? 1 : -1;
  const sd = /<sheetData\b[^>]*?(?:\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
  if (sd && sd[1] !== undefined) {
    const rows = sd[1].replace(/<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (row) => {
      const r = Number(attr(/^<row\b[^>]*>/.exec(row)![0], 'r'));
      if (op.kind === 'delete' && r === op.at) return '';
      if (!moves(r)) return row;
      const nr = r + delta;
      return row.replace(/^<row\b[^>]*>/, (t) => withAttr(t, 'r', String(nr))).replace(/(<c\b[^>]*?\br=")([A-Z]+)\d+(")/g, `$1$2${nr}$3`);
    });
    xml = xml.replace(sd[0], () => sd[0].replace(sd[1]!, () => rows));
  }
  // Ranges outside the cell data.
  const head = xml.slice(0, xml.indexOf('<sheetData'));
  const tailStart = xml.indexOf('</sheetData>') >= 0 ? xml.indexOf('</sheetData>') : xml.indexOf('<sheetData');
  let before = head; let tail = xml.slice(tailStart);
  const body = xml.slice(head.length, tailStart);
  before = before.replace(/(<dimension\b[^>]*\bref=")([^"]*)(")/, (m, o: string, v: string, c: string) => `${o}${shiftRefText(v, op) ?? v}${c}`);
  const attrRanges = (s: string) => s
    .replace(/<(mergeCell|hyperlink|ignoredError|protectedRange)\b[^>]*?\/>/g, (tag) => {
      const name = /^<(\w+)/.exec(tag)![1]!;
      const key = name === 'mergeCell' || name === 'hyperlink' ? 'ref' : 'sqref';
      const next = sqrefShift(attr(tag, key) ?? '', op);
      return next ? withAttr(tag, key, next) : '';
    })
    .replace(/<(autoFilter|sortState)\b[^>]*>/g, (tag) => { const v = attr(tag, 'ref'); const n = v ? shiftRefText(v, op) : null; return v && n ? withAttr(tag, 'ref', n) : tag; })
    .replace(/<conditionalFormatting\b[^>]*>[\s\S]*?<\/conditionalFormatting>/g, (blk) => {
      const open = /^<conditionalFormatting\b[^>]*>/.exec(blk)![0];
      const next = sqrefShift(attr(open, 'sqref') ?? '', op);
      return next ? blk.replace(open, withAttr(open, 'sqref', next)) : '';
    })
    .replace(/<dataValidation\b[^>]*>[\s\S]*?<\/dataValidation>/g, (blk) => {
      const open = /^<dataValidation\b[^>]*>/.exec(blk)![0];
      const next = sqrefShift(attr(open, 'sqref') ?? '', op);
      return next ? blk.replace(open, withAttr(open, 'sqref', next)) : '';
    });
  tail = attrRanges(tail);
  before = attrRanges(before);
  // The counts must match what is left.
  const fix = (s: string) => s
    .replace(/<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/, (m, inner: string) => { const n = (inner.match(/<mergeCell\b/g) ?? []).length; return n ? m.replace(/\bcount="\d+"/, `count="${n}"`) : ''; })
    .replace(/<dataValidations\b[^>]*>([\s\S]*?)<\/dataValidations>/, (m, inner: string) => { const n = (inner.match(/<dataValidation\b/g) ?? []).length; return n ? m.replace(/\bcount="\d+"/, `count="${n}"`) : ''; });
  xml = fix(before + body + tail);
  // The new row.
  if (op.kind === 'insert' && a.newRow) xml = insertRow(xml, a);
  return xml;
}

function insertRow(xml: string, a: RowEditInput): string {
  const { op } = a; const nr = a.newRow!;
  // Column styles come from the row above (unchanged by the shift).
  const above = new RegExp(`<row\\b[^>]*\\br="${op.at - 1}"[^>]*?(?:/>|>[\\s\\S]*?</row>)`).exec(xml)?.[0] ?? '';
  const styles = new Map<number, string>();
  for (const m of above.matchAll(/<c\b[^>]*?\br="([A-Z]+)\d+"[^>]*>/g)) { const s = /\bs="(\d+)"/.exec(m[0])?.[1]; if (s) styles.set(colNum(m[1]!), s); }
  const cells: string[] = [];
  const cols = new Set<number>([...styles.keys()]);
  nr.values.forEach((_v, i) => cols.add(nr.startCol + i));
  for (const c of [...cols].sort((x, y) => x - y)) {
    const idx = c - nr.startCol;
    let v = idx >= 0 && idx < nr.values.length ? nr.values[idx]!.trim() : '';
    if (v.startsWith('=') && v.length > 1) {
      let f = v.slice(1);
      for (const h of a.history) f = shiftFormula(f, h, op.sheet);
      f = shiftFormula(f, op, op.sheet);
      v = `=${f}`;
    }
    const ref = `${colName(c)}${op.at}`;
    if (!v && !styles.has(c)) continue;
    cells.push(nr.cellXml(ref, styles.get(c) ?? null, v));
  }
  const rowXml = `<row r="${op.at}">${cells.join('')}</row>`;
  if (/<sheetData\s*\/>/.test(xml)) return xml.replace(/<sheetData\s*\/>/, `<sheetData>${rowXml}</sheetData>`);
  const later = [...xml.matchAll(/<row\b[^>]*?\br="(\d+)"/g)].find((m) => Number(m[1]) > op.at);
  return later ? xml.slice(0, later.index) + rowXml + xml.slice(later.index!) : xml.replace(/<\/sheetData>/, `${rowXml}</sheetData>`);
}
