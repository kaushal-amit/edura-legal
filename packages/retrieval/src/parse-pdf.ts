// Phase 8 — I: PDF parsing with scanned-page OCR, vision descriptions, tracked-change markup and passwords.
import { joinPages } from './parse.js';
import { getImageDescriber, ocrMaxPages, OCR_LOW_CONFIDENCE, visionMaxImages, type ParseOptions } from './hooks.js';
import { openOcr } from './ocr.js';
import { isPdfPasswordError, PasswordError } from './protect.js';
import type { ParsedDocument } from './types.js';

/** Pixels per PDF point when rendering a page for OCR (2.5 = about 180 dpi) and for the vision model. */
const OCR_SCALE = 2.5;
const VISION_SCALE = 1.5;
/** A page with fewer non-space characters than this counts as having no text layer. */
const EMPTY_PAGE_CHARS = 12;

const canvasImport = () => import('@napi-rs/canvas');

type Rect = { x0: number; y0: number; x1: number; y1: number };
type Edit = { kind: 'del' | 'ins'; text: string };

function annotationRects(a: any): Rect[] {
  let q: any = a.quadPoints;
  if (q && !Array.isArray(q) && typeof q === 'object') q = Array.from({ length: Number(q.length ?? Object.keys(q).length) }, (_, i) => q[i]);
  const rects: Rect[] = [];
  if (Array.isArray(q) && q.length) {
    // pdf.js gives either flat numbers (8 per quad) or arrays of {x,y} points per quad.
    const quads: Array<Array<{ x: number; y: number }>> = [];
    if (typeof q[0] === 'number') {
      for (let i = 0; i + 7 < q.length; i += 8) quads.push([0, 2, 4, 6].map((k) => ({ x: q[i + k], y: q[i + k + 1] })));
    } else {
      for (const quad of q) quads.push(Array.isArray(quad) ? quad : []);
    }
    for (const pts of quads) {
      if (pts.length < 4) continue;
      const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y);
      rects.push({ x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
    }
  }
  if (!rects.length && Array.isArray(a.rect) && a.rect.length === 4) {
    rects.push({ x0: Math.min(a.rect[0], a.rect[2]), x1: Math.max(a.rect[0], a.rect[2]), y0: Math.min(a.rect[1], a.rect[3]), y1: Math.max(a.rect[1], a.rect[3]) });
  }
  return rects;
}

function charWeight(c: string): number {
  if (/[ijl.,;:'!|]/.test(c)) return 0.45;
  if (/\s/.test(c)) return 0.55;
  if (/[ftr()\[\]-]/.test(c)) return 0.6;
  if (/[mwMW@]/.test(c)) return 1.5;
  if (/[A-Z0-9]/.test(c)) return 1.15;
  return 1;
}

/** The text under a markup rectangle: items whose box overlaps it vertically, sliced proportionally by x. */
function textUnder(items: any[], r: Rect): string {
  let out = '';
  for (const it of items) {
    const str: string = it.str ?? '';
    if (!str.trim()) continue;
    const x = it.transform?.[4] ?? 0; const y = it.transform?.[5] ?? 0;
    const w = it.width ?? 0; const h = it.height || Math.abs(it.transform?.[3] ?? 10);
    const cy = y + h / 2;
    if (cy < r.y0 - 1 || cy > r.y1 + 1) continue;
    if (x + w < r.x0 || x > r.x1 || w <= 0) continue;
    // Estimate each character's x-extent from typical proportional-font widths, then keep the characters whose
    // centre lies inside the markup rectangle; widen to whole words (markup covers words, estimates are rough).
    const weights = [...str].map(charWeight);
    const total = weights.reduce((p, c) => p + c, 0) || 1;
    let acc = 0; let a = -1; let b = -1;
    for (let i = 0; i < weights.length; i++) {
      const centre = x + ((acc + weights[i] / 2) / total) * w;
      acc += weights[i];
      if (centre >= r.x0 && centre <= r.x1) { if (a < 0) a = i; b = i + 1; }
    }
    if (a < 0) continue;
    while (a > 0 && !/\s/.test(str[a - 1])) a--;
    while (b < str.length && !/\s/.test(str[b])) b++;
    out += (out ? ' ' : '') + str.slice(a, b).trim();
  }
  return out.trim();
}

/**
 * Strike-through and underline markup annotations become `[-text-]` and `[+text+]` in the page text (the same notation
 * used for Word tracked changes); comment annotations become `[Comment (Author): text]`.
 */
export async function pdfMarkupForPage(page: any): Promise<{ edits: Edit[]; comments: string[] }> {
  const annots: any[] = await page.getAnnotations().catch(() => []);
  const marks = annots.filter((a) => ['StrikeOut', 'Underline', 'Squiggly'].includes(a.subtype));
  const comments = annots
    .filter((a) => ['Text', 'FreeText', 'Caret', 'StrikeOut', 'Underline', 'Highlight'].includes(a.subtype) && typeof a.contentsObj?.str === 'string' && a.contentsObj.str.trim())
    .map((a) => `[Comment (${(a.titleObj?.str as string) || 'Reviewer'}): ${String(a.contentsObj.str).trim()}]`);
  if (!marks.length) return { edits: [], comments };
  const tc = await page.getTextContent();
  const items = (tc.items as any[]).filter((i) => typeof i.str === 'string');
  const edits: Edit[] = [];
  for (const a of marks) {
    const text = annotationRects(a).map((r) => textUnder(items, r)).filter(Boolean).join(' ').trim();
    if (text) edits.push({ kind: a.subtype === 'StrikeOut' ? 'del' : 'ins', text });
  }
  return { edits, comments };
}

export function applyPdfMarkup(pageText: string, m: { edits: Edit[]; comments: string[] }): { text: string; applied: number } {
  let text = pageText; let applied = 0; const loose: string[] = [];
  for (const e of m.edits) {
    const wrapped = e.kind === 'del' ? `[-${e.text}-]` : `[+${e.text}+]`;
    const at = text.indexOf(e.text);
    if (at >= 0) { text = text.slice(0, at) + wrapped + text.slice(at + e.text.length); applied++; } else loose.push(wrapped);
  }
  const tail = [...loose, ...m.comments];
  if (tail.length) text += `\n${tail.join('\n')}`;
  return { text, applied: applied + loose.length + m.comments.length };
}

async function pageHasImages(page: any, OPS: any): Promise<boolean> {
  try {
    const ops = await page.getOperatorList();
    const img = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintJpegXObject].filter((x) => x != null));
    return ops.fnArray.some((f: number) => img.has(f));
  } catch { return false; }
}

async function renderPage(pdf: any, pageNum: number, scale: number): Promise<Buffer> {
  const { renderPageAsImage } = await import('unpdf');
  const ab = await renderPageAsImage(pdf, pageNum, { canvasImport, scale });
  return Buffer.from(ab);
}

export async function parsePdfDocument(buf: Buffer, opts: ParseOptions = {}): Promise<ParsedDocument> {
  const { getDocumentProxy, extractText, getMeta, getResolvedPDFJS } = await import('unpdf');
  const fileName = opts.fileName ?? 'file.pdf';
  let pdf: any;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf), opts.password ? { password: opts.password } : {});
  } catch (e) {
    const pw = isPdfPasswordError(e);
    if (pw) throw new PasswordError(pw.incorrect || opts.password ? 'password_incorrect' : 'password_required', fileName);
    throw e;
  }
  try {
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    let info: Record<string, unknown> = {};
    try { info = ((await getMeta(pdf))?.info ?? {}) as Record<string, unknown>; } catch { /* optional */ }
    const pageTexts: string[] = [...text];
    const metadata: Record<string, unknown> = {
      pageCount: totalPages,
      title: typeof info.Title === 'string' && info.Title ? info.Title : undefined,
      author: typeof info.Author === 'string' && info.Author ? info.Author : undefined,
    };
    const notes: string[] = [];
    if (opts.password) metadata.passwordProtected = true;

    // Strike-through / underline markup and comment annotations.
    let markupCount = 0;
    for (let i = 0; i < pageTexts.length; i++) {
      try {
        const page = await pdf.getPage(i + 1);
        const m = await pdfMarkupForPage(page);
        if (m.edits.length || m.comments.length) {
          const r = applyPdfMarkup(pageTexts[i], m);
          pageTexts[i] = r.text; markupCount += r.applied;
        }
      } catch { /* markup is best-effort */ }
    }
    if (markupCount) {
      metadata.annotated = true;
      metadata.pdfMarkup = markupCount;
      notes.push('Strike-through and underline markup was kept as annotated text: [-deleted-] and [+underlined+].');
    }

    const allowExtra = opts.ocr !== false;
    const empty = pageTexts.map((t, i) => (t.replace(/\s/g, '').length < EMPTY_PAGE_CHARS ? i : -1)).filter((i) => i >= 0);
    const describer = opts.vision === false ? null : getImageDescriber();
    const describe = async (png: Buffer, mode: 'describe' | 'transcribe', page: number) => {
      if (!describer) return null;
      try {
        return await describer({ image: png, mimeType: 'image/png', mode, fileName, page, workspaceId: opts.workspaceId ?? null, signal: opts.signal });
      } catch { return null; }
    };

    // Image-only pages: render and OCR (with a vision fallback for pages Tesseract reads poorly).
    if (allowExtra && empty.length) {
      const max = ocrMaxPages();
      const todo = empty.slice(0, max);
      let session: Awaited<ReturnType<typeof openOcr>> | null = null;
      let confSum = 0; let done = 0; let visionTranscribed = 0;
      try {
        session = await openOcr({ languages: opts.languages, signal: opts.signal });
        for (const i of todo) {
          if (opts.signal?.aborted) throw new Error('aborted');
          const png = await renderPage(pdf, i + 1, OCR_SCALE);
          const r = await session.recognize(png);
          let t = r.text;
          if (r.confidence < OCR_LOW_CONFIDENCE && describer && visionTranscribed < visionMaxImages()) {
            const v = await describe(png, 'transcribe', i + 1);
            if (v && v.trim().length > t.trim().length * 0.5) { t = v; visionTranscribed++; }
          }
          pageTexts[i] = t;
          confSum += r.confidence; done++;
        }
        metadata.ocrLanguages = session.languages;
        notes.push(...session.notes);
      } finally { await session?.close(); }
      metadata.ocr = true;
      metadata.ocrPages = done;
      metadata.ocrConfidence = done ? Math.round(confSum / done) : undefined;
      if (visionTranscribed) metadata.visionTranscribedPages = visionTranscribed;
      if (empty.length > max) notes.push(`Only the first ${max} of ${empty.length} image-only pages were OCR'd (OCR_MAX_PAGES).`);
      if (empty.length === totalPages) metadata.scanned = true;
    }

    // Charts, diagrams and photos on pages that do have text: describe them with the vision model.
    if (allowExtra && describer) {
      const { OPS } = await getResolvedPDFJS() as any;
      let described = 0;
      const max = visionMaxImages();
      for (let i = 0; i < pageTexts.length && described < max; i++) {
        if (empty.includes(i)) continue;
        if (opts.signal?.aborted) throw new Error('aborted');
        const page = await pdf.getPage(i + 1);
        if (!(await pageHasImages(page, OPS))) continue;
        const d = await describe(await renderPage(pdf, i + 1, VISION_SCALE), 'describe', i + 1);
        if (d?.trim()) { pageTexts[i] += `\n\n[Figure on page ${i + 1}: ${d.trim()}]`; described++; }
      }
      if (described) { metadata.visionDescribed = described; notes.push(`${described} page${described === 1 ? '' : 's'} with images or charts were described by the vision model.`); }
    }
    if (notes.length) metadata.ingestNotes = notes;
    const joined = joinPages(pageTexts);
    if (!joined.text.replace(/\s/g, '').length) metadata.needsOcr = true;
    return { ...joined, metadata };
  } finally {
    await pdf.loadingTask?.destroy?.().catch?.(() => undefined);
  }
}
