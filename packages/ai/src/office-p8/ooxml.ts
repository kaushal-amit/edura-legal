// Phase 8 — F: in-place edits of Office files, working on the OOXML parts so formatting survives.
// Word and PowerPoint: paragraphs are rewritten run by run (a word-level diff keeps unchanged text in its
// original runs, so bold, italics, fonts and fields stay where they were; new text takes the formatting of the run
// it replaces or follows). Excel: cells are rewritten in the sheet XML, keeping each cell's style. Every other part
// of the package is copied unchanged.
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { RowEditError, applyRowOp, type RowOp } from './xlsx-rows.js';
import { OFFICE_EDIT_MAX_CHANGES, type OfficeChange, type OfficeEditFormat } from '@edura/shared';

export interface OfficeUnit {
  /** Stable address of the unit (see OfficeChangeSchema). */
  target: string;
  text: string;
  /** Human label: "Paragraph 12", "Header 1, paragraph 2", "Slide 3", "Sheet1!B4". */
  location: string;
}

export interface ApplyOutcome {
  buffer: Buffer;
  applied: number;
  skipped: { target: string; reason: string }[];
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
const encode = (s: string) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const encodeAttr = (s: string) => encode(s).replace(/"/g, '&quot;');

// ───────────────────────── Word-level diff ─────────────────────────

type Op = { kind: 'eq' | 'del' | 'ins'; text: string };

const tokenize = (s: string): string[] => s.match(/\s+|[^\s]+/g) ?? [];

/** Word-level diff (LCS); falls back to a common prefix / suffix split for very long paragraphs. */
export function diffWords(a: string, b: string): Op[] {
  const x = tokenize(a); const y = tokenize(b);
  const n = x.length; const m = y.length;
  if (n * m > 250_000) {
    let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let q = 0; while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
    const ops: Op[] = [];
    if (p) ops.push({ kind: 'eq', text: a.slice(0, p) });
    if (a.length - p - q > 0) ops.push({ kind: 'del', text: a.slice(p, a.length - q) });
    if (b.length - p - q > 0) ops.push({ kind: 'ins', text: b.slice(p, b.length - q) });
    if (q) ops.push({ kind: 'eq', text: a.slice(a.length - q) });
    return ops;
  }
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const ops: Op[] = [];
  const push = (kind: Op['kind'], text: string) => { const last = ops[ops.length - 1]; if (last && last.kind === kind) last.text += text; else ops.push({ kind, text }); };
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push('eq', x[i]!); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { push('del', x[i]!); i++; }
    else { push('ins', y[j]!); j++; }
  }
  while (i < n) push('del', x[i++]!);
  while (j < m) push('ins', y[j++]!);
  // Within a hunk, deletions come before insertions (so new text takes the formatting of what it replaces).
  const out: Op[] = [];
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k]!; const nx = ops[k + 1];
    if (o.kind === 'ins' && nx?.kind === 'del') { out.push(nx, o); k++; } else out.push(o);
  }
  return out;
}

/**
 * Distributes `next` over text runs whose current texts are `parts`: unchanged words stay in their run, inserted
 * words go to the run of the text they replace (or of the preceding text). Returns the new text of each run.
 */
export function redistribute(parts: string[], next: string): string[] {
  const old = parts.join('');
  const owner: number[] = [];
  parts.forEach((p, i) => { for (let k = 0; k < p.length; k++) owner.push(i); });
  const out = parts.map(() => '');
  if (!parts.length) return out;
  let k = 0; let hunkDel: number | null = null;
  for (const op of diffWords(old, next)) {
    if (op.kind === 'eq') {
      for (let c = 0; c < op.text.length; c++) out[owner[k + c]!] += old[k + c];
      k += op.text.length; hunkDel = null;
    } else if (op.kind === 'del') {
      if (hunkDel === null) hunkDel = k;
      k += op.text.length;
    } else {
      const anchor = hunkDel !== null ? owner[hunkDel]! : k > 0 ? owner[k - 1]! : 0;
      out[anchor] += op.text;
    }
  }
  return out;
}

// ───────────────────────── Paragraph rewriting (Word w:, DrawingML a:) ─────────────────────────

interface Dialect { prefix: 'w' | 'a'; para: RegExp; text: RegExp }
const WORD: Dialect = {
  prefix: 'w',
  /** Innermost paragraphs only (no nested <w:p>, e.g. text boxes inside a paragraph). */
  para: /<w:p\b[^>]*?(?:\/>|>(?:(?!<w:p\b)[\s\S])*?<\/w:p>)/g,
  text: /<w:t(?=[\s>/])([^>]*?)(\/?)>(?:([\s\S]*?)<\/w:t>)?/g,
};
const DRAWING: Dialect = {
  prefix: 'a',
  para: /<a:p\b[^>]*?(?:\/>|>[\s\S]*?<\/a:p>)/g,
  text: /<a:t(?=[\s>/])([^>]*?)(\/?)>(?:([\s\S]*?)<\/a:t>)?/g,
};

function paraTexts(xml: string, d: Dialect): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(new RegExp(d.text.source, 'g'))) out.push(m[2] === '/' ? '' : decode(m[3] ?? ''));
  return out;
}

export function paragraphPlainText(xml: string, d: Dialect = WORD): string { return paraTexts(xml, d).join(''); }

function writeText(d: Dialect, attrs: string, text: string): string {
  if (d.prefix === 'w') {
    const a = attrs.replace(/\s*xml:space="[^"]*"/, '');
    return text ? `<w:t${a} xml:space="preserve">${encode(text)}</w:t>` : `<w:t${a}></w:t>`;
  }
  return `<a:t${attrs}>${encode(text)}</a:t>`;
}

/** Rewrites a paragraph's text to `next`, run by run. A paragraph without text runs gets one new run. */
export function rewriteParagraph(xml: string, next: string, d: Dialect = WORD): string {
  const flat = next.replace(/\r?\n+/g, ' ');
  const texts = paraTexts(xml, d);
  if (!texts.length) {
    if (!flat) return xml;
    const run = d.prefix === 'w' ? `<w:r><w:t xml:space="preserve">${encode(flat)}</w:t></w:r>` : `<a:r><a:t>${encode(flat)}</a:t></a:r>`;
    if (/\/>$/.test(xml)) return xml.replace(/\/>$/, `>${run}</${d.prefix}:p>`);
    // DrawingML: runs go before <a:endParaRPr>; Word: at the end of the paragraph.
    if (d.prefix === 'a' && /<a:endParaRPr\b/.test(xml)) return xml.replace(/<a:endParaRPr\b/, `${run}<a:endParaRPr`);
    return xml.replace(new RegExp(`</${d.prefix}:p>$`), `${run}</${d.prefix}:p>`);
  }
  const parts = redistribute(texts, flat);
  let i = 0;
  return xml.replace(new RegExp(d.text.source, 'g'), (whole, attrs: string, selfClose: string) => {
    const idx = i++;
    if (selfClose === '/' && !parts[idx]) return whole;
    return writeText(d, attrs, parts[idx] ?? '');
  });
}

/** A new paragraph after `xml` with the same paragraph properties and the first run's formatting. */
export function cloneParagraph(xml: string, text: string, d: Dialect = WORD): string {
  const p = d.prefix;
  const open = (xml.match(new RegExp(`^<${p}:p\\b[^>]*?>`))?.[0] ?? `<${p}:p>`).replace(/\s+w14:(?:paraId|textId)="[^"]*"/g, '').replace(/\/>$/, '>');
  const pPr = xml.match(new RegExp(`<${p}:pPr\\b[^>]*?(?:/>|>[\\s\\S]*?</${p}:pPr>)`))?.[0] ?? '';
  // The first run's own formatting only (a later run's bold must not leak into the new paragraph).
  const rPr = xml.match(new RegExp(`<${p}:r\\b[^>]*>(\\s*<${p}:rPr\\b[^>]*?(?:/>|>[\\s\\S]*?</${p}:rPr>))?`))?.[1]?.trim() ?? '';
  const flat = text.replace(/\r?\n+/g, ' ');
  if (p === 'w') return `${open}${pPr}<w:r>${rPr}<w:t xml:space="preserve">${encode(flat)}</w:t></w:r></w:p>`;
  const end = xml.match(/<a:endParaRPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:endParaRPr>)/)?.[0] ?? '';
  return `${open}${pPr}<a:r>${rPr}<a:t>${encode(flat)}</a:t></a:r>${end}</a:p>`;
}

interface ParaRef { start: number; end: number; xml: string; text: string }

function paragraphsOf(xml: string, d: Dialect): ParaRef[] {
  const out: ParaRef[] = [];
  for (const m of xml.matchAll(new RegExp(d.para.source, 'g'))) out.push({ start: m.index!, end: m.index! + m[0].length, xml: m[0], text: paragraphPlainText(m[0], d) });
  return out;
}

const insideTableCell = (xml: string, pos: number, p: string) => {
  const before = xml.slice(0, pos);
  return (before.match(new RegExp(`<${p}:tc\\b`, 'g'))?.length ?? 0) > (before.match(new RegExp(`</${p}:tc>`, 'g'))?.length ?? 0);
};

/** Apply paragraph changes (`n` = paragraph index) to one XML part. Changes are applied from the end backwards. */
function applyToPart(xml: string, changes: { n: number; change: OfficeChange; target: string }[], d: Dialect, skipped: ApplyOutcome['skipped']): { xml: string; applied: number } {
  const paras = paragraphsOf(xml, d);
  let applied = 0;
  // Several changes may address one paragraph (e.g. replace + insert_after): group them.
  const byN = new Map<number, typeof changes>();
  for (const c of changes) byN.set(c.n, [...(byN.get(c.n) ?? []), c]);
  for (const n of [...byN.keys()].sort((a, b) => b - a)) {
    const p = paras[n];
    const list = byN.get(n)!;
    if (!p) { for (const c of list) skipped.push({ target: c.target, reason: 'Paragraph not found' }); continue; }
    let cur = p.xml; let after = '';
    for (const { change, target } of list) {
      if (change.before && change.op !== 'insert_after' && norm(change.before) !== norm(p.text)) { skipped.push({ target, reason: 'The paragraph changed since the edit was proposed' }); continue; }
      if (change.op === 'replace') { cur = rewriteParagraph(cur, change.after, d); applied++; }
      else if (change.op === 'delete') {
        // A table cell (and a DrawingML text body) must keep at least one paragraph: empty it instead.
        cur = d.prefix === 'a' || insideTableCell(xml, p.start, d.prefix) ? rewriteParagraph(cur, '', d) : '';
        applied++;
      } else {
        const blocks = change.after.split(/\r?\n\s*\r?\n/).map((s) => s.trim()).filter(Boolean);
        after += blocks.map((b) => cloneParagraph(p.xml, b, d)).join('');
        applied++;
      }
    }
    xml = xml.slice(0, p.start) + cur + after + xml.slice(p.end);
  }
  return { xml, applied };
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

// ───────────────────────── Word ─────────────────────────

const DOCX_PART_RE = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
const partLabel = (short: string) => short === 'document' ? '' : short.replace(/^(header|footer)(\d*)$/, (_, k: string, n: string) => `${k[0]!.toUpperCase()}${k.slice(1)} ${n || 1}, `).replace(/^(footnotes|endnotes)$/, (k) => `${k[0]!.toUpperCase()}${k.slice(1)}, `);

async function docxParts(zip: JSZip): Promise<string[]> {
  const parts = Object.keys(zip.files).filter((n) => DOCX_PART_RE.test(n));
  if (!parts.includes('word/document.xml')) throw new Error('This file is not a Word document (word/document.xml is missing).');
  return parts.sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
}

async function docxUnits(zip: JSZip): Promise<OfficeUnit[]> {
  const out: OfficeUnit[] = [];
  for (const part of await docxParts(zip)) {
    const short = part.slice(5, -4);
    const xml = await zip.file(part)!.async('string');
    paragraphsOf(xml, WORD).forEach((p, n) => {
      if (p.text.trim()) out.push({ target: `p:${short}:${n}`, text: p.text, location: `${partLabel(short)}paragraph ${n + 1}`.replace(/^p/, 'P') });
    });
  }
  return out;
}

async function applyDocx(zip: JSZip, changes: OfficeChange[]): Promise<{ applied: number; skipped: ApplyOutcome['skipped'] }> {
  const skipped: ApplyOutcome['skipped'] = [];
  const byPart = new Map<string, { n: number; change: OfficeChange; target: string }[]>();
  for (const c of changes) {
    const m = /^p:([a-z]+\d*):(\d+)$/.exec(c.target);
    if (!m) { skipped.push({ target: c.target, reason: 'Unknown target' }); continue; }
    const part = `word/${m[1]}.xml`;
    if (!DOCX_PART_RE.test(part) || !zip.file(part)) { skipped.push({ target: c.target, reason: 'Unknown part' }); continue; }
    byPart.set(part, [...(byPart.get(part) ?? []), { n: Number(m[2]), change: c, target: c.target }]);
  }
  let applied = 0;
  for (const [part, list] of byPart) {
    const r = applyToPart(await zip.file(part)!.async('string'), list, WORD, skipped);
    zip.file(part, r.xml);
    applied += r.applied;
  }
  return { applied, skipped };
}

// ───────────────────────── PowerPoint ─────────────────────────

const slideNo = (n: string) => Number(/slide(\d+)\.xml$/.exec(n)?.[1] ?? 0);

async function pptxSlides(zip: JSZip): Promise<string[]> {
  const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => slideNo(a) - slideNo(b));
  if (!slides.length && !zip.file('ppt/presentation.xml')) throw new Error('This file is not a PowerPoint presentation.');
  return slides;
}

// Speaker notes: the text of each slide's notes page body placeholder, addressed "n<slide>:<paragraph>". A notes page is
// created from the deck's notes master when a slide has none. Charts are not edited.
const NOTES_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relsOf = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');
const joinPath = (from: string, target: string) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
  return parts.join('/');
};

async function notesPartOf(zip: JSZip, slidePart: string): Promise<string | null> {
  const rels = await zip.file(relsOf(slidePart))?.async('string');
  const rel = rels?.match(/<Relationship\b[^>]*>/g)?.find((r) => /\/notesSlide"/.test(r));
  const target = rel && /\bTarget="([^"]+)"/.exec(rel)?.[1];
  const part = target ? joinPath(slidePart, target) : null;
  return part && zip.file(part) ? part : null;
}

const hasNotesMaster = (zip: JSZip) => Object.keys(zip.files).some((n) => /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(n));

/** The notes page's body placeholder shape (the text box that holds the speaker notes). */
function notesBody(xml: string): { start: number; end: number; xml: string } | null {
  for (const m of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)) {
    if (/<p:ph\b[^>]*\btype="body"/.test(m[0]) && /<p:txBody>/.test(m[0])) return { start: m.index!, end: m.index! + m[0].length, xml: m[0] };
  }
  return null;
}

async function pptxNotesUnits(zip: JSZip, slidePart: string, s: number): Promise<OfficeUnit[]> {
  const part = await notesPartOf(zip, slidePart);
  const body = part ? notesBody(await zip.file(part)!.async('string')) : null;
  const out: OfficeUnit[] = [];
  if (body) paragraphsOf(body.xml, DRAWING).forEach((p, n) => { if (p.text.trim()) out.push({ target: `n${s}:${n}`, text: p.text, location: `Slide ${s} notes, paragraph ${n + 1}` }); });
  // An empty notes page (or none) can still be filled in, as long as the deck has a notes master to build it from.
  if (!out.length && (body || hasNotesMaster(zip))) out.push({ target: `n${s}:0`, text: '', location: `Slide ${s} notes (empty)` });
  return out;
}

async function createNotesPart(zip: JSZip, slidePart: string): Promise<string> {
  const used = Object.keys(zip.files).map((n) => Number(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/.exec(n)?.[1] ?? 0));
  const k = Math.max(0, ...used) + 1;
  const part = `ppt/notesSlides/notesSlide${k}.xml`;
  const master = Object.keys(zip.files).filter((n) => /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(n)).sort()[0]!;
  zip.file(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes ${NOTES_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
  zip.file(relsOf(part), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/notesMaster" Target="../notesMasters/${master.split('/').pop()}"/><Relationship Id="rId2" Type="${REL_NS}/slide" Target="../slides/${slidePart.split('/').pop()}"/></Relationships>`);
  const slideRels = relsOf(slidePart);
  const cur = (await zip.file(slideRels)?.async('string')) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  const ids = [...cur.matchAll(/\bId="rId(\d+)"/g)].map((m) => Number(m[1]));
  zip.file(slideRels, cur.replace(/<\/Relationships>/, `<Relationship Id="rId${Math.max(0, ...ids) + 1}" Type="${REL_NS}/notesSlide" Target="../notesSlides/notesSlide${k}.xml"/></Relationships>`));
  const ct = await zip.file('[Content_Types].xml')?.async('string');
  if (ct) zip.file('[Content_Types].xml', ct.replace(/<\/Types>/, `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>`));
  return part;
}

async function applyPptxNotes(zip: JSZip, bySlide: Map<number, { n: number; change: OfficeChange; target: string }[]>, skipped: ApplyOutcome['skipped']): Promise<number> {
  let applied = 0;
  for (const [s, list] of bySlide) {
    const slidePart = `ppt/slides/slide${s}.xml`;
    if (!zip.file(slidePart)) { for (const c of list) skipped.push({ target: c.target, reason: 'Unknown slide' }); continue; }
    let part = await notesPartOf(zip, slidePart);
    if (!part) {
      if (!hasNotesMaster(zip)) { for (const c of list) skipped.push({ target: c.target, reason: 'The presentation has no notes master, so a notes page cannot be created; add a note in PowerPoint once and try again' }); continue; }
      part = await createNotesPart(zip, slidePart);
    }
    const xml = await zip.file(part)!.async('string');
    const body = notesBody(xml);
    if (!body) { for (const c of list) skipped.push({ target: c.target, reason: 'The notes page has no notes text box' }); continue; }
    const r = applyToPart(body.xml, list, DRAWING, skipped);
    zip.file(part, xml.slice(0, body.start) + r.xml + xml.slice(body.end));
    applied += r.applied;
  }
  return applied;
}

async function pptxUnits(zip: JSZip): Promise<OfficeUnit[]> {
  const out: OfficeUnit[] = [];
  for (const part of await pptxSlides(zip)) {
    const s = slideNo(part);
    const xml = await zip.file(part)!.async('string');
    paragraphsOf(xml, DRAWING).forEach((p, n) => { if (p.text.trim()) out.push({ target: `s${s}:${n}`, text: p.text, location: `Slide ${s}, paragraph ${n + 1}` }); });
    out.push(...await pptxNotesUnits(zip, part, s));
  }
  return out;
}

async function applyPptx(zip: JSZip, changes: OfficeChange[]): Promise<{ applied: number; skipped: ApplyOutcome['skipped'] }> {
  const skipped: ApplyOutcome['skipped'] = [];
  const bySlide = new Map<string, { n: number; change: OfficeChange; target: string }[]>();
  const notes = new Map<number, { n: number; change: OfficeChange; target: string }[]>();
  for (const c of changes) {
    const nm = /^n(\d+):(\d+)$/.exec(c.target);
    if (nm) { notes.set(Number(nm[1]), [...(notes.get(Number(nm[1])) ?? []), { n: Number(nm[2]), change: c, target: c.target }]); continue; }
    const m = /^s(\d+):(\d+)$/.exec(c.target);
    const part = m ? `ppt/slides/slide${m[1]}.xml` : '';
    if (!m || !zip.file(part)) { skipped.push({ target: c.target, reason: 'Unknown slide' }); continue; }
    bySlide.set(part, [...(bySlide.get(part) ?? []), { n: Number(m[2]), change: c, target: c.target }]);
  }
  let applied = 0;
  for (const [part, list] of bySlide) {
    const r = applyToPart(await zip.file(part)!.async('string'), list, DRAWING, skipped);
    zip.file(part, r.xml);
    applied += r.applied;
  }
  applied += await applyPptxNotes(zip, notes, skipped);
  return { applied, skipped };
}

// ───────────────────────── Excel ─────────────────────────

const MAX_XLSX_UNITS = 4000;

export function quoteSheet(name: string): string {
  return /^[A-Za-z0-9_.]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

export function parseCellTarget(target: string): { sheet: string; cell: string } | null {
  const m = /^('(?:[^']|'')+'|[^!]+)!\$?([A-Z]{1,3})\$?([0-9]{1,7})$/.exec(target.trim());
  if (!m) return null;
  const sheet = m[1]!.startsWith("'") ? m[1]!.slice(1, -1).replace(/''/g, "'") : m[1]!;
  return { sheet, cell: `${m[2]}${m[3]}` };
}

function xlsxUnits(buffer: Buffer): OfficeUnit[] {
  const wb = XLSX.read(buffer, { type: 'buffer', cellFormula: true, cellText: true, cellDates: false });
  const out: OfficeUnit[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    for (const addr of Object.keys(ws)) {
      if (addr.startsWith('!')) continue;
      const c = ws[addr] as XLSX.CellObject;
      const text = c.f ? `=${c.f}` : c.w ?? (c.v == null ? '' : String(c.v));
      if (!String(text).trim()) continue;
      const target = `${quoteSheet(name)}!${addr}`;
      out.push({ target, text: String(text), location: target });
      if (out.length >= MAX_XLSX_UNITS) return out;
    }
  }
  return out;
}

const colNum = (col: string) => [...col].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const splitRef = (ref: string) => { const m = /^([A-Z]+)(\d+)$/.exec(ref)!; return { col: m[1]!, row: Number(m[2]) }; };

async function sheetPaths(zip: JSZip): Promise<Map<string, string>> {
  const wb = await zip.file('xl/workbook.xml')?.async('string');
  const rels = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!wb || !rels) throw new Error('This file is not an Excel workbook.');
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1]; const t = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && t) targets.set(id, t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}`);
  }
  const out = new Map<string, string>();
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(m[0])?.[1]; const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1] ?? /\b\w+:id="([^"]+)"/.exec(m[0])?.[1];
    if (name !== undefined && rid && targets.get(rid)) out.set(decode(name), targets.get(rid)!);
  }
  return out;
}

/** New XML for a cell, keeping its style index (`s`). Formulas lose their cached value (recalculated on open). */
export function cellXml(ref: string, style: string | null, value: string): { xml: string; formula: boolean } {
  const s = style ? ` s="${style}"` : '';
  const v = value.trim();
  if (!v) return { xml: `<c r="${ref}"${s}/>`, formula: false };
  if (v.startsWith('=') && v.length > 1) return { xml: `<c r="${ref}"${s}><f>${encode(v.slice(1))}</f></c>`, formula: true };
  if (/^-?\d{1,15}(\.\d+)?$/.test(v) && !/^-?0\d/.test(v)) return { xml: `<c r="${ref}"${s}><v>${v}</v></c>`, formula: false };
  return { xml: `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${encode(value)}</t></is></c>`, formula: false };
}

/** Set a cell's value in a worksheet XML (creating the row / cell in order when missing). */
export function setCell(xml: string, ref: string, value: string): { xml: string; formula: boolean } {
  const cellRe = new RegExp(`<c\\b(?=[^>]*\\br="${ref}")[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
  const existing = cellRe.exec(xml);
  if (existing) {
    const style = /\bs="(\d+)"/.exec(existing[0].match(/^<c\b[^>]*>/)?.[0] ?? existing[0])?.[1] ?? null;
    const next = cellXml(ref, style, value);
    return { xml: xml.slice(0, existing.index) + next.xml + xml.slice(existing.index + existing[0].length), formula: next.formula };
  }
  const { col, row } = splitRef(ref);
  const next = cellXml(ref, null, value);
  if (/<sheetData\s*\/>/.test(xml)) return { xml: xml.replace(/<sheetData\s*\/>/, `<sheetData><row r="${row}">${next.xml}</row></sheetData>`), formula: next.formula };
  const rowRe = new RegExp(`<row\\b(?=[^>]*\\br="${row}")[^>]*?(?:/>|>[\\s\\S]*?</row>)`);
  const r = rowRe.exec(xml);
  if (r) {
    let rowXml = r[0];
    if (rowXml.endsWith('/>')) rowXml = `${rowXml.slice(0, -2)}></row>`;
    const cells = [...rowXml.matchAll(/<c\b[^>]*?\br="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)];
    const after = cells.find((c) => colNum(c[1]!) > colNum(col));
    rowXml = after ? rowXml.slice(0, after.index) + next.xml + rowXml.slice(after.index!) : rowXml.replace(/<\/row>$/, `${next.xml}</row>`);
    return { xml: xml.slice(0, r.index) + rowXml + xml.slice(r.index + r[0].length), formula: next.formula };
  }
  const rows = [...xml.matchAll(/<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g)];
  const later = rows.find((x) => Number(x[1]) > row);
  const rowXml = `<row r="${row}">${next.xml}</row>`;
  const out = later ? xml.slice(0, later.index) + rowXml + xml.slice(later.index!) : xml.replace(/<\/sheetData>/, `${rowXml}</sheetData>`);
  return { xml: out, formula: next.formula };
}

async function forceRecalculation(zip: JSZip): Promise<void> {
  const wbPath = 'xl/workbook.xml';
  let wb = await zip.file(wbPath)!.async('string');
  if (/<calcPr\b/.test(wb)) wb = wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (_m, attrs: string, sc: string) => `<calcPr${attrs.replace(/\s*fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${sc}>`);
  else wb = wb.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>');
  zip.file(wbPath, wb);
  // The calculation chain lists formula cells: drop it so Excel rebuilds it.
  if (zip.file('xl/calcChain.xml')) {
    zip.remove('xl/calcChain.xml');
    const relPath = 'xl/_rels/workbook.xml.rels';
    const rels = await zip.file(relPath)?.async('string');
    if (rels) zip.file(relPath, rels.replace(/<Relationship\b[^>]*calcChain[^>]*\/>/g, ''));
    const ct = await zip.file('[Content_Types].xml')?.async('string');
    if (ct) zip.file('[Content_Types].xml', ct.replace(/<Override\b[^>]*calcChain[^>]*\/>/g, ''));
  }
}

/** `Sheet!5:5` or `Sheet!5`: a whole row. */
export function parseRowTarget(target: string): { sheet: string; row: number } | null {
  const m = /^('(?:[^']|'')+'|[^!]+)!\$?([0-9]{1,7})(?::\$?([0-9]{1,7}))?$/.exec(target.trim());
  if (!m || (m[3] && m[3] !== m[2])) return null;
  const sheet = m[1]!.startsWith("'") ? m[1]!.slice(1, -1).replace(/''/g, "'") : m[1]!;
  return { sheet, row: Number(m[2]) };
}

async function applyXlsx(zip: JSZip, changes: OfficeChange[]): Promise<{ applied: number; skipped: ApplyOutcome['skipped'] }> {
  const skipped: ApplyOutcome['skipped'] = [];
  const paths = await sheetPaths(zip);
  const bySheet = new Map<string, { ref: string; change: OfficeChange }[]>();
  const rowOps: { op: RowOp; change: OfficeChange; values: string[]; startCol: number }[] = [];
  for (const c of changes) {
    const row = parseRowTarget(c.target);
    const cell = row ? null : parseCellTarget(c.target);
    const sheet = row?.sheet ?? cell?.sheet;
    const path = sheet ? paths.get(sheet) : undefined;
    if (!sheet || !path || !zip.file(path)) { skipped.push({ target: c.target, reason: 'Unknown sheet or cell' }); continue; }
    if (c.op === 'insert_after') {
      const after = row?.row ?? Number(/(\d+)$/.exec(cell!.cell)![1]);
      rowOps.push({ op: { kind: 'insert', at: after + 1, sheet }, change: c, values: c.after.split('\t'), startCol: row ? 1 : colNum(/^([A-Z]+)/.exec(cell!.cell)![1]!) });
    } else if (row && c.op === 'delete') {
      rowOps.push({ op: { kind: 'delete', at: row.row, sheet }, change: c, values: [], startCol: 1 });
    } else if (row) {
      skipped.push({ target: c.target, reason: 'A row target can only be inserted after or deleted' });
    } else {
      bySheet.set(path, [...(bySheet.get(path) ?? []), { ref: cell!.cell, change: c }]);
    }
  }
  let applied = 0; let formulas = false;
  // Cell values first, in the addresses of the original sheet: row changes then move them along with everything else.
  for (const [path, list] of bySheet) {
    let xml = await zip.file(path)!.async('string');
    for (const { ref, change } of list) {
      const r = setCell(xml, ref, change.op === 'delete' ? '' : change.after);
      xml = r.xml; formulas ||= r.formula; applied++;
    }
    zip.file(path, xml);
  }
  // Row changes from the bottom up (so every address still means what the file's original layout said), deletes first on a tie.
  rowOps.sort((x, y) => y.op.at - x.op.at || (x.op.kind === 'delete' ? -1 : 1) - (y.op.kind === 'delete' ? -1 : 1));
  const history: RowOp[] = [];
  for (const r of rowOps) {
    try {
      await applyRowOp({
        zip, sheets: paths, op: r.op, history,
        newRow: r.op.kind === 'insert' ? { values: r.values, startCol: r.startCol, cellXml: (ref, style, value) => cellXml(ref, style, value).xml } : undefined,
      });
      history.push(r.op); applied++; formulas = true;
    } catch (e) {
      if (!(e instanceof RowEditError)) throw e;
      skipped.push({ target: r.change.target, reason: e.message });
    }
  }
  if (formulas) await forceRecalculation(zip);
  return { applied, skipped };
}

// ───────────────────────── Entry points ─────────────────────────

/** The editable units of a file (non-empty paragraphs or cells), in document order. */
export async function extractOfficeUnits(format: OfficeEditFormat, buffer: Buffer): Promise<OfficeUnit[]> {
  if (format === 'xlsx') {
    await sheetPaths(await JSZip.loadAsync(buffer)); // validates the package
    return xlsxUnits(buffer);
  }
  const zip = await JSZip.loadAsync(buffer);
  return format === 'docx' ? docxUnits(zip) : pptxUnits(zip);
}

/** Apply changes to a copy of the file (the input buffer is not modified). */
export async function applyOfficeChanges(format: OfficeEditFormat, buffer: Buffer, changes: OfficeChange[]): Promise<ApplyOutcome> {
  const zip = await JSZip.loadAsync(buffer);
  const list = changes.slice(0, OFFICE_EDIT_MAX_CHANGES);
  const r = format === 'docx' ? await applyDocx(zip, list) : format === 'pptx' ? await applyPptx(zip, list) : await applyXlsx(zip, list);
  const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer: out, applied: r.applied, skipped: r.skipped };
}

export { encodeAttr as _encodeAttr };
