import { extractDocxAnnotated, sheetToCellMarkdown } from './parse-office.js';
import type { ParsedDocument, ParsedPage } from './types.js';

/** Normalizes newlines / NULs without changing the meaning of offsets computed afterwards. */
function clean(s: string): string {
  return s
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n');
}

/** Joins per-page texts with blank lines, recording each page's char range in the final text. */
export function joinPages(pageTexts: string[], sep = '\n\n'): { text: string; pages: ParsedPage[] } {
  let text = '';
  const pages: ParsedPage[] = [];
  pageTexts.forEach((raw, i) => {
    const t = clean(raw).trim();
    if (i > 0) text += sep;
    const charStart = text.length;
    text += t;
    pages.push({ page: i + 1, charStart, charEnd: text.length });
  });
  return { text, pages };
}

function single(text: string, metadata: Record<string, unknown> = {}): ParsedDocument {
  return { text: clean(text).trim(), pages: [], metadata };
}

function decodeUtf8(buf: Buffer): string {
  return new TextDecoder('utf-8').decode(buf);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

// ───────────── individual parsers ─────────────

async function parsePdf(buf: Buffer): Promise<ParsedDocument> {
  const { getDocumentProxy, extractText, getMeta } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  let info: Record<string, unknown> = {};
  try {
    const meta = await getMeta(pdf);
    info = (meta?.info ?? {}) as Record<string, unknown>;
  } catch { /* metadata is optional */ }
  const joined = joinPages(text);
  const metadata: Record<string, unknown> = {
    pageCount: totalPages,
    title: typeof info.Title === 'string' && info.Title ? info.Title : undefined,
    author: typeof info.Author === 'string' && info.Author ? info.Author : undefined,
  };
  if (!joined.text.replace(/\s/g, '').length) metadata.needsOcr = true;
  return { ...joined, metadata };
}

async function parseDocx(buf: Buffer): Promise<ParsedDocument> {
  // Phase 7 F3: tracked changes and comments are kept as annotated text ([+ins+] [-del-] [Comment (Author): ...]).
  try {
    const annotated = await extractDocxAnnotated(buf);
    if (annotated) {
      return single(annotated.text, {
        annotated: true, trackedChanges: { insertions: annotated.insertions, deletions: annotated.deletions }, commentCount: annotated.comments,
      });
    }
  } catch { /* fall back to the plain extraction */ }
  const mammoth = await import('mammoth');
  const fn = (mammoth as any).extractRawText ?? (mammoth as any).default?.extractRawText;
  const res = await fn({ buffer: buf });
  return single(res.value, { warnings: (res.messages ?? []).length });
}

function parseRtf(buf: Buffer): ParsedDocument {
  let s = buf.toString('latin1');
  // drop groups that never contain body text
  s = s.replace(/\{\\\*[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '');
  s = s.replace(/\{\\(fonttbl|colortbl|stylesheet|info|pict)[\s\S]*?\}\s*\}/g, '');
  s = s
    .replace(/\\par[d]?\b ?/g, '\n')
    .replace(/\\line\b ?/g, '\n')
    .replace(/\\tab\b ?/g, '\t')
    .replace(/\\'([0-9a-f]{2})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_m, d) => String.fromCharCode((Number(d) + 65536) % 65536))
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/\\([{}\\])/g, '$1')
    .replace(/[{}]/g, '');
  return single(s);
}

async function parseHtml(buf: Buffer): Promise<ParsedDocument> {
  const { convert } = await import('html-to-text');
  const html = decodeUtf8(buf);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
  const text = convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
      { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false } },
    ],
  });
  return single(text, { title });
}

function parseJson(buf: Buffer): ParsedDocument {
  const raw = decodeUtf8(buf);
  try {
    return single(JSON.stringify(JSON.parse(raw.replace(/^﻿/, '')), null, 2));
  } catch {
    return single(raw, { invalidJson: true });
  }
}

function parseXml(buf: Buffer): ParsedDocument {
  const raw = decodeUtf8(buf);
  const text = raw
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<\/(p|para|div|section|title|heading|h\d|li|item|row|br)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]{2,}/g, ' ');
  return single(decodeEntities(text).split('\n').map((l) => l.trim()).join('\n'));
}

function mdCell(v: unknown): string {
  if (v == null) return '';
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/** Converts a 2-D array to a markdown table (first non-empty row = header). */
export function rowsToMarkdown(rows: unknown[][]): string {
  const data = rows.filter((r) => r.some((c) => mdCell(c) !== ''));
  if (!data.length) return '';
  const width = Math.max(...data.map((r) => r.length));
  const line = (r: unknown[]) => '| ' + Array.from({ length: width }, (_, i) => mdCell(r[i])).join(' | ') + ' |';
  const out = [line(data[0]), '|' + Array.from({ length: width }, () => ' --- ').join('|') + '|'];
  for (const r of data.slice(1)) out.push(line(r));
  return out.join('\n');
}

async function parseSheet(buf: Buffer, ext: string): Promise<ParsedDocument> {
  const XLSX = await import('xlsx');
  const read = (XLSX as any).read ?? (XLSX as any).default?.read;
  const utils = (XLSX as any).utils ?? (XLSX as any).default?.utils;
  const wb = ext === 'csv'
    ? read(decodeUtf8(buf).replace(/^﻿/, ''), { type: 'string', raw: true })
    : read(buf, { type: 'buffer', cellDates: true, cellFormula: true });
  const parts: string[] = [];
  const sheetNames: string[] = wb.SheetNames;
  let formulaCount = 0;
  for (const name of sheetNames) {
    if (ext === 'csv') {
      const md = rowsToMarkdown(utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' }));
      if (md) parts.push(md);
      continue;
    }
    // Phase 7 F2: rows and formulas carry Sheet!Cell addresses so citations can point to a cell.
    const { md, formulas } = sheetToCellMarkdown(utils, wb.Sheets[name], name);
    formulaCount += formulas;
    if (md.includes('|')) parts.push(`## Sheet: ${name}\n\n${md}`);
  }
  return single(parts.join('\n\n'), ext === 'csv' ? { sheets: sheetNames } : { sheets: sheetNames, cellRefs: true, formulaCount });
}

async function parseEml(buf: Buffer): Promise<ParsedDocument> {
  const { simpleParser } = await import('mailparser');
  const mail = await simpleParser(buf);
  const one = (a: any): string => (a?.value ?? [])
    .map((v: any) => (v.name ? `${v.name} <${v.address ?? ''}>` : v.address ?? ''))
    .join(', ');
  const addr = (a: any): string => (Array.isArray(a) ? a.map(one).join(', ') : one(a));
  let body = mail.text ?? '';
  if (!body.trim() && typeof mail.html === 'string') {
    const { convert } = await import('html-to-text');
    body = convert(mail.html, { wordwrap: false });
  }
  const attachments = (mail.attachments ?? []).map((a) => a.filename ?? 'attachment');
  const header = [
    `From: ${addr(mail.from)}`,
    `To: ${addr(mail.to)}`,
    mail.cc ? `Cc: ${addr(mail.cc)}` : '',
    mail.date ? `Date: ${mail.date.toISOString()}` : '',
    `Subject: ${mail.subject ?? ''}`,
    attachments.length ? `Attachments: ${attachments.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  return single(`${header}\n\n${body}`, {
    subject: mail.subject, from: addr(mail.from), date: mail.date?.toISOString(), attachments,
  });
}

async function parseMsg(buf: Buffer): Promise<ParsedDocument> {
  const mod: any = await import('@kenjiuno/msgreader');
  const MsgReader = mod.default?.default ?? mod.default ?? mod.MsgReader;
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const data = new MsgReader(ab).getFileData();
  if (data.error) throw new Error('Could not read .msg file: ' + data.error);
  const recips = (data.recipients ?? []).map((r: any) => r.name ? `${r.name} <${r.email ?? r.smtpAddress ?? ''}>` : r.email ?? '').join(', ');
  const attachments = (data.attachments ?? []).map((a: any) => a.fileName ?? a.name ?? 'attachment');
  const date = data.messageDeliveryTime ?? data.clientSubmitTime ?? data.creationTime;
  const header = [
    `From: ${data.senderName ?? ''}${data.senderEmail ? ` <${data.senderEmail}>` : ''}`,
    `To: ${recips}`,
    date ? `Date: ${date}` : '',
    `Subject: ${data.subject ?? ''}`,
    attachments.length ? `Attachments: ${attachments.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  let body: string = data.body ?? '';
  if (!body.trim() && data.bodyHtml) {
    const { convert } = await import('html-to-text');
    body = convert(data.bodyHtml, { wordwrap: false });
  }
  return single(`${header}\n\n${body}`, { subject: data.subject, from: data.senderEmail, date, attachments });
}

async function parsePptx(buf: Buffer): Promise<ParsedDocument> {
  const JSZipMod: any = await import('jszip');
  const JSZip = JSZipMod.default ?? JSZipMod;
  const zip = await JSZip.loadAsync(buf);
  const slideFiles = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const texts: string[] = [];
  for (const f of slideFiles) {
    const xml: string = await zip.file(f).async('string');
    const paras = xml.split(/<\/a:p>/).map((p) =>
      decodeEntities([...p.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join('')).trim(),
    ).filter(Boolean);
    const n = texts.length + 1;
    texts.push(`Slide ${n}\n${paras.join('\n')}`);
  }
  const joined = joinPages(texts);
  return { ...joined, metadata: { slideCount: slideFiles.length } };
}

async function parseImage(buf: Buffer, signal?: AbortSignal): Promise<ParsedDocument> {
  let worker: any;
  // Aborting (e.g. a caller's timeout) terminates the OCR worker instead of leaving it running.
  const onAbort = () => { void worker?.terminate?.().catch?.(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) throw new Error('aborted');
    const tess: any = await import('tesseract.js');
    const createWorker = tess.createWorker ?? tess.default?.createWorker;
    worker = await createWorker('eng');
    if (signal?.aborted) throw new Error('aborted');
    const { data } = await worker.recognize(buf);
    const text: string = data?.text ?? '';
    if (!text.trim()) throw new Error('no text recognized');
    return single(text, { ocr: true, ocrConfidence: data?.confidence });
  } catch (e) {
    throw new Error(`OCR failed for image: ${(e as Error).message ?? e}`);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await worker?.terminate?.().catch?.(() => undefined);
  }
}

/** Parses a document buffer by file extension into plain text + page ranges. */
export async function parseDocument(buffer: Buffer, ext: string, opts: { signal?: AbortSignal } = {}): Promise<ParsedDocument> {
  const e = ext.toLowerCase().replace(/^\./, '');
  switch (e) {
    case 'pdf': return parsePdf(buffer);
    case 'docx': return parseDocx(buffer);
    case 'rtf': return parseRtf(buffer);
    case 'txt':
    case 'md': return single(decodeUtf8(buffer));
    case 'html':
    case 'htm': return parseHtml(buffer);
    case 'json': return parseJson(buffer);
    case 'xml': return parseXml(buffer);
    case 'csv':
    case 'xls':
    case 'xlsx': return parseSheet(buffer, e);
    case 'eml': return parseEml(buffer);
    case 'msg': return parseMsg(buffer);
    case 'pptx': return parsePptx(buffer);
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'tif':
    case 'tiff': return parseImage(buffer, opts.signal);
    default: throw new Error(`Unsupported file type: .${e}`);
  }
}
