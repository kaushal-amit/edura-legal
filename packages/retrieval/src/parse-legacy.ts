// Phase 8 — I: legacy Office files (.doc, .ppt), Outlook data files (.pst) and image files (OCR + vision, GIF).
import { cfb } from './office-crypto.js';
import { getImageDescriber, visionMaxImages, type ParseOptions } from './hooks.js';
import { openOcr } from './ocr.js';
import { joinPages } from './parse.js';
import type { ParsedDocument } from './types.js';

const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\u0000/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
const LIMITED = 'Legacy .doc/.ppt files are read as text only: tables, images and formatting are not kept. Save as .docx/.pptx for full fidelity.';

// ───────────── .doc ─────────────

export async function parseDoc(buf: Buffer): Promise<ParsedDocument> {
  // @ts-ignore word-extractor ships no type declarations
  const mod: any = await import('word-extractor');
  const WordExtractor = mod.default?.default ?? mod.default ?? mod;
  const doc = await new WordExtractor().extract(buf);
  const parts = [doc.getBody?.() ?? ''];
  const footnotes: string = doc.getFootnotes?.() ?? '';
  const endnotes: string = doc.getEndnotes?.() ?? '';
  const headers: string = doc.getHeaders?.({ includeFooters: false }) ?? '';
  if (headers.trim()) parts.unshift(`[Header] ${headers.trim()}`);
  if (footnotes.trim()) parts.push(`Footnotes\n${footnotes.trim()}`);
  if (endnotes.trim()) parts.push(`Endnotes\n${endnotes.trim()}`);
  return { text: clean(parts.join('\n\n')), pages: [], metadata: { legacyFormat: 'doc', limitedFormatting: true, ingestNotes: [LIMITED] } };
}

// ───────────── .ppt ─────────────

/** PowerPoint binary: records are (verInst u16, type u16, length u32, data). Containers (ver 0xF) hold records. */
function pptRecords(buf: Buffer, start: number, end: number, out: { slides: string[][]; cur: string[] | null; flat?: boolean }, depth = 0): void {
  let p = start;
  while (p + 8 <= end && depth < 12) {
    const verInst = buf.readUInt16LE(p);
    const type = buf.readUInt16LE(p + 2);
    const len = buf.readUInt32LE(p + 4);
    const bodyStart = p + 8;
    const bodyEnd = Math.min(end, bodyStart + len);
    if (len > end - bodyStart + 1) break;
    if ((verInst & 0x0f) === 0x0f) {
      // Slide container (1006) and notes container (1008) start a new page of text.
      if (type === 1006 && !out.flat) { out.cur = []; out.slides.push(out.cur); }
      pptRecords(buf, bodyStart, bodyEnd, out, depth + 1);
    } else if (type === 0x0fa0 || type === 0x0fa8) {
      const text = type === 0x0fa0 ? buf.subarray(bodyStart, bodyEnd).toString('utf16le') : buf.subarray(bodyStart, bodyEnd).toString('latin1');
      const t = text.replace(/\r/g, '\n').replace(/\u000b/g, '\n').replace(/\u0000/g, '').trim();
      // Text outside a slide container belongs to masters and layouts ("Click to edit Master title style"): skipped.
      if (t && out.cur) out.cur.push(t);
    }
    p = bodyEnd;
  }
}

export async function parsePpt(buf: Buffer): Promise<ParsedDocument> {
  const c = cfb.read(buf, { type: 'buffer' });
  const entry = cfb.find(c, 'PowerPoint Document') ?? cfb.find(c, '/PowerPoint Document');
  if (!entry?.content) throw new Error('Could not read this .ppt file (no PowerPoint Document stream).');
  const data = Buffer.from(entry.content);
  const out = { slides: [] as string[][], cur: null as string[] | null };
  pptRecords(data, 0, data.length, out);
  let slides = out.slides.filter((s) => s.length);
  // Text atoms sit in the document's SlideListWithText (not inside each slide container), so when slides are empty
  // fall back to one page per text group.
  if (!slides.length) {
    const all: string[] = [];
    const flat = { slides: [all], cur: all, flat: true };
    pptRecords(data, 0, data.length, flat);
    slides = all.length ? all.map((t) => [t]) : [];
  }
  if (!slides.length) throw new Error('No text found in this .ppt file.');
  const pages = slides.map((s, i) => `Slide ${i + 1}\n${s.join('\n')}`);
  const joined = joinPages(pages);
  return { ...joined, metadata: { legacyFormat: 'ppt', slideCount: pages.length, limitedFormatting: true, ingestNotes: [LIMITED] } };
}

// ───────────── .pst ─────────────

const PST_MAX_MESSAGES = Number(process.env.PST_MAX_MESSAGES ?? 5000);
const PST_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const ATTACHMENT_EXT = new Set(['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'txt', 'rtf', 'csv', 'html', 'htm', 'eml', 'md']);

/** The pieces of pst-extractor the reader needs, so tests can supply a fake mailbox. */
export interface PstReader {
  root: PstFolderLike;
}
export interface PstFolderLike {
  displayName: string;
  getSubFolders(): PstFolderLike[];
  contentCount: number;
  getNextChild(): PstMessageLike | null;
}
export interface PstMessageLike {
  subject?: string; senderName?: string; senderEmailAddress?: string; displayTo?: string; displayCC?: string;
  clientSubmitTime?: Date | null; messageDeliveryTime?: Date | null;
  body?: string; bodyHTML?: string; numberOfAttachments?: number;
  getAttachment(i: number): { filename?: string; longFilename?: string; size?: number; fileInputStream?: { length: { toNumber(): number }; readCompletely(t: Buffer): void } | null } | null;
  messageClass?: string;
}

async function openPst(buf: Buffer): Promise<PstReader> {
  const mod: any = await import('pst-extractor');
  const PSTFile = mod.PSTFile ?? mod.default?.PSTFile;
  return { root: new PSTFile(buf).getRootFolder() };
}

/**
 * Indexes a .pst as one document in which every message is a "page": headers, body and the text of readable
 * attachments (so a citation points to a message). Attachment text is parsed with the normal parsers.
 */
export async function parsePst(buf: Buffer, opts: ParseOptions = {}, reader?: PstReader): Promise<ParsedDocument> {
  const { parseDocument } = await import('./parse.js');
  const r = reader ?? await openPst(buf);
  const pages: string[] = [];
  let attachmentCount = 0; let attachmentTexts = 0; let truncated = false;

  const messageText = async (m: PstMessageLike, folderPath: string): Promise<string> => {
    let body = m.body ?? '';
    if (!body.trim() && m.bodyHTML) {
      const { convert } = await import('html-to-text');
      body = convert(m.bodyHTML, { wordwrap: false });
    }
    const date = m.clientSubmitTime ?? m.messageDeliveryTime;
    const names: string[] = [];
    const atts: string[] = [];
    const n = m.numberOfAttachments ?? 0;
    for (let i = 0; i < n; i++) {
      let att: ReturnType<PstMessageLike['getAttachment']> = null;
      try { att = m.getAttachment(i); } catch { continue; }
      const name = att?.longFilename || att?.filename || `attachment-${i + 1}`;
      names.push(name);
      attachmentCount++;
      const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
      const stream = att?.fileInputStream;
      if (!stream || !ATTACHMENT_EXT.has(ext)) continue;
      try {
        const size = stream.length.toNumber();
        if (size <= 0 || size > PST_MAX_ATTACHMENT_BYTES) continue;
        const data = Buffer.alloc(size);
        stream.readCompletely(data);
        const parsed = await parseDocument(data, ext, { ...opts, ocr: false, vision: false, fileName: name });
        if (parsed.text.trim()) { atts.push(`--- Attachment: ${name} ---\n${parsed.text.trim().slice(0, 60_000)}`); attachmentTexts++; }
      } catch { /* an unreadable attachment is skipped; its name stays in the header */ }
    }
    const header = [
      `Folder: ${folderPath}`,
      `From: ${m.senderName ?? ''}${m.senderEmailAddress ? ` <${m.senderEmailAddress}>` : ''}`,
      m.displayTo ? `To: ${m.displayTo}` : '',
      m.displayCC ? `Cc: ${m.displayCC}` : '',
      date ? `Date: ${date.toISOString?.() ?? String(date)}` : '',
      `Subject: ${m.subject ?? ''}`,
      names.length ? `Attachments: ${names.join(', ')}` : '',
    ].filter(Boolean).join('\n');
    return [header, '', body.trim(), ...atts].join('\n');
  };

  const walk = async (folder: PstFolderLike, path: string): Promise<void> => {
    if (opts.signal?.aborted) throw new Error('aborted');
    if (folder.contentCount > 0) {
      let m: PstMessageLike | null = null;
      for (;;) {
        try { m = folder.getNextChild(); } catch { break; }
        if (!m) break;
        if (pages.length >= PST_MAX_MESSAGES) { truncated = true; return; }
        if (m.messageClass && !/^IPM\.(Note|Post|Schedule|Appointment)/i.test(m.messageClass) && !/^IPM$/i.test(m.messageClass)) continue;
        try { pages.push(await messageText(m, path || "/")); } catch { /* skip an unreadable message */ }
      }
    }
    let subs: PstFolderLike[] = [];
    try { subs = folder.getSubFolders?.() ?? []; } catch { subs = []; }
    {
      for (const sub of subs) {
        if (truncated) return;
        await walk(sub, `${path}/${sub.displayName}`);
      }
    }
  };
  await walk(r.root, '');
  if (!pages.length) throw new Error('No messages found in this .pst file.');
  const joined = joinPages(pages, '\n\n');
  const notes = [`Indexed ${pages.length} message${pages.length === 1 ? '' : 's'}${attachmentCount ? ` and the text of ${attachmentTexts} of ${attachmentCount} attachments` : ''}. Each message is one page.`];
  if (truncated) notes.push(`Only the first ${PST_MAX_MESSAGES} messages were indexed (PST_MAX_MESSAGES).`);
  return { ...joined, metadata: { messageCount: pages.length, attachmentCount, attachmentsIndexed: attachmentTexts, pstTruncated: truncated || undefined, ingestNotes: notes } };
}

// ───────────── images (png, jpg, gif, tiff) ─────────────

/** Converts GIF/WebP and anything else the OCR engine cannot read into PNG (first frame). */
export async function toPng(buf: Buffer): Promise<Buffer> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(buf);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, img.width, img.height);
  ctx.drawImage(img, 0, 0);
  return canvas.toBuffer('image/png');
}

/** OCR (in the requested languages) plus a vision-model description of what the image shows. */
export async function parseImageDocument(buf: Buffer, ext: string, opts: ParseOptions = {}): Promise<ParsedDocument> {
  const describer = opts.vision === false || opts.ocr === false ? null : getImageDescriber();
  let png = buf;
  if (ext === 'gif') png = await toPng(buf);
  const metadata: Record<string, unknown> = { ocr: true };
  const notes: string[] = [];
  let ocrText = ''; let confidence = 0;
  let ocrError: string | null = null;
  const session = await openOcr({ languages: opts.languages, signal: opts.signal });
  try {
    const r = await session.recognize(png);
    ocrText = r.text.trim(); confidence = r.confidence;
    metadata.ocrLanguages = session.languages;
    notes.push(...session.notes);
  } catch (e) {
    ocrError = String((e as Error)?.message ?? e);
  } finally { await session.close(); }
  if (ocrError && !describer) throw new Error(`OCR failed for image: ${ocrError}`);
  metadata.ocrConfidence = Math.round(confidence);
  const parts: string[] = [];
  if (ocrText) parts.push(ocrText);
  if (describer) {
    try {
      let image = png;
      if (ext === 'tif' || ext === 'tiff') image = await toPng(buf).catch(() => png);
      const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
      const d = await describer({ image, mimeType, mode: 'describe', fileName: opts.fileName ?? `image.${ext}`, workspaceId: opts.workspaceId ?? null, signal: opts.signal });
      if (d?.trim()) { parts.push(`[Image description: ${d.trim()}]`); metadata.visionDescribed = 1; notes.push('The image was described by the vision model.'); }
    } catch { /* vision is best-effort */ }
  }
  const text = parts.join('\n\n').trim();
  if (!text) throw new Error(ocrError ? `OCR failed for image: ${ocrError}` : 'OCR failed for image: no text recognized');
  if (notes.length) metadata.ingestNotes = notes;
  return { text: clean(text), pages: [], metadata };
}

/** Embedded pictures of an OOXML package (docx media / pptx slide media), described by the vision model. */
export async function describeOfficeImages(zip: any, kind: 'docx' | 'pptx', opts: ParseOptions): Promise<{ perSlide: Map<number, string[]>; all: string[] }> {
  const out = { perSlide: new Map<number, string[]>(), all: [] as string[] };
  const describer = opts.vision === false || opts.ocr === false ? null : getImageDescriber();
  if (!describer) return out;
  const max = visionMaxImages();
  const names = Object.keys(zip.files).filter((n) => new RegExp(`^${kind === 'docx' ? 'word' : 'ppt'}/media/[^/]+\\.(png|jpe?g|gif)$`, 'i').test(n));
  const slideOf = new Map<string, number>();
  if (kind === 'pptx') {
    for (const n of Object.keys(zip.files)) {
      const m = /^ppt\/slides\/_rels\/slide(\d+)\.xml\.rels$/.exec(n);
      if (!m) continue;
      const rels: string = await zip.file(n).async('string');
      for (const t of rels.matchAll(/Target="\.\.\/media\/([^"]+)"/g)) slideOf.set(`ppt/media/${t[1]}`, Number(m[1]));
    }
  }
  let count = 0;
  for (const n of names.sort()) {
    if (count >= max || opts.signal?.aborted) break;
    const data: Buffer = await zip.file(n).async('nodebuffer');
    if (data.length < 8 * 1024) continue; // icons, bullets and rules
    const ext = /\.(\w+)$/.exec(n)![1].toLowerCase();
    try {
      const image = ext === 'gif' ? await toPng(data) : data;
      const d = await describer({ image, mimeType: ext === 'png' || ext === 'gif' ? 'image/png' : 'image/jpeg', mode: 'describe', fileName: opts.fileName ?? n, workspaceId: opts.workspaceId ?? null, signal: opts.signal });
      if (!d?.trim()) continue;
      count++;
      const line = `[Image ${n.split('/').pop()}: ${d.trim()}]`;
      const slide = slideOf.get(n);
      if (slide) out.perSlide.set(slide, [...(out.perSlide.get(slide) ?? []), line]); else out.all.push(line);
    } catch { /* skip */ }
  }
  return out;
}


