'use client';
/**
 * Word JavaScript API calls used by the Word task pane. The same code runs against real Word and the
 * harness fake (which implements the subset used here). Feature-detects WordApi 1.4 for tracked
 * changes and comments.
 */
import { addinEscapeWordSearch, addinSearchPlan } from '@edura/shared';
import { officeAsync, supports } from './office';

export interface WordCapabilities {
  /** WordApi 1.3: search, ranges, expandTo, getRange. */
  ranges: boolean;
  /** WordApi 1.4: changeTrackingMode and insertComment. */
  tracking: boolean;
  /** Export the document as .docx (getFileAsync Compressed). */
  file: boolean;
}

export function wordCapabilities(): WordCapabilities {
  return {
    ranges: supports('WordApi', '1.3'),
    tracking: supports('WordApi', '1.4'),
    file: typeof window.Office?.context?.document?.getFileAsync === 'function',
  };
}

export async function readWordText(scope: 'selection' | 'document'): Promise<string> {
  return Word.run(async (ctx) => {
    const r = scope === 'selection' ? ctx.document.getSelection() : ctx.document.body;
    r.load('text');
    await ctx.sync();
    return r.text ?? '';
  });
}

/** The document's file name from its URL, or a fallback. */
export function wordFileName(): string {
  const url = window.Office?.context?.document?.url ?? '';
  const last = decodeURIComponent(url.split(/[\\/]/).pop() ?? '').split('?')[0] ?? '';
  const name = last.trim() || 'Document.docx';
  return /\.docx?$/i.test(name) ? name.replace(/\.doc$/i, '.docx') : `${name}.docx`;
}

/**
 * A per-document key for remembering the pane's thread or review: the document's full URL or path when Word
 * gives one (two files called "MSA.docx" in different folders stay apart), else its name.
 */
export function wordDocumentKey(): string {
  const url = (window.Office?.context?.document?.url ?? '').trim();
  return url || wordFileName();
}

/** The open document as .docx bytes (getFileAsync, sliced). Null when the host cannot export it. */
export async function readWordDocx(): Promise<Uint8Array | null> {
  const office = window.Office;
  if (!office?.context?.document?.getFileAsync) return null;
  let file: Office.File;
  try {
    file = await officeAsync<Office.File>((cb) => office.context.document.getFileAsync(office.FileType.Compressed, { sliceSize: 4 * 1024 * 1024 }, cb));
  } catch {
    return null;
  }
  try {
    const parts: Uint8Array[] = [];
    for (let i = 0; i < file.sliceCount; i++) {
      const slice = await officeAsync<Office.Slice>((cb) => file.getSliceAsync(i, cb));
      parts.push(new Uint8Array(slice.data as number[]));
    }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  } finally {
    file.closeAsync();
  }
}

/** The document as a File for upload: .docx when possible, otherwise its body text as .txt. */
export async function wordDocumentFile(): Promise<{ file: File; kind: 'docx' | 'txt' }> {
  const name = wordFileName();
  const docx = await readWordDocx();
  if (docx && docx.length > 0) {
    const copy = new Uint8Array(docx); // detach from any shared buffer
    return { file: new File([copy], name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), kind: 'docx' };
  }
  const text = await readWordText('document');
  return { file: new File([text], name.replace(/\.docx$/i, '.txt'), { type: 'text/plain' }), kind: 'txt' };
}

/**
 * Find `quote` in `scope`. Short quotes are searched directly; long or multi-paragraph quotes search
 * the start and the end (Word refuses search strings over 255 characters) and expand the range.
 */
async function findQuote(ctx: Word.RequestContext, scope: Word.Range | Word.Body, quote: string, occurrence = 0): Promise<Word.Range | null> {
  const plan = addinSearchPlan(quote);
  if (!plan.start) return null;
  const opts = { matchCase: true, ignorePunct: false, ignoreSpace: false } as Word.SearchOptions;
  const starts = scope.search(addinEscapeWordSearch(plan.start), opts);
  starts.load('items');
  await ctx.sync();
  if (!starts.items.length) return null;
  const pick = starts.items[Math.min(Math.max(occurrence, 0), starts.items.length - 1)]!;
  if (!plan.end) return pick;
  const rest = pick.expandTo(scope.getRange('End' as Word.RangeLocation.end));
  const ends = rest.search(addinEscapeWordSearch(plan.end), opts);
  ends.load('items');
  await ctx.sync();
  if (!ends.items.length) return null;
  return pick.expandTo(ends.items[0]!);
}

/** Loose fallback: the first eight words of the quote. */
function headWords(quote: string): string {
  return quote.trim().split(/\s+/).slice(0, 8).join(' ');
}

/** Select (and scroll to) the cited text. Returns false when it cannot be found. */
export async function selectQuoteInWord(quote: string): Promise<boolean> {
  return Word.run(async (ctx) => {
    let r = await findQuote(ctx, ctx.document.body, quote);
    if (!r) {
      const head = headWords(quote);
      if (head && head !== quote.trim()) r = await findQuote(ctx, ctx.document.body, head);
    }
    if (!r) return false;
    r.select();
    await ctx.sync();
    return true;
  });
}

export interface ApplyEditInput {
  original: string;
  replacement: string;
  /** Rationale to add as a Word comment (WordApi 1.4). */
  comment?: string | null;
  occurrence?: number;
  /** Selection-scope suggestions look in the current selection first. */
  preferSelection?: boolean;
  /** Phase 8 — W: replace every occurrence (redactions, placeholder fills) instead of one. Short, single-line originals only. */
  all?: boolean;
}

export type ApplyEditResult = { ok: true; tracked: boolean; commented: boolean; replaced?: number } | { ok: false; reason: string };

/**
 * Replace `original` with `replacement` as a tracked change: turns on Track Changes (WordApi 1.4),
 * finds the text, `insertText(replacement, 'Replace')`, and optionally `insertComment(comment)`.
 */
export async function applyWordEdit(input: ApplyEditInput): Promise<ApplyEditResult> {
  const caps = wordCapabilities();
  try {
    return await Word.run(async (ctx) => {
      let tracked = false;
      if (caps.tracking) {
        ctx.document.changeTrackingMode = Word.ChangeTrackingMode.trackAll;
        tracked = true;
      }
      if (input.all && !addinSearchPlan(input.original).end) {
        // Phase 8 — W: every occurrence, in the selection when the edit came from a selection, else the body.
        const opts = { matchCase: true, ignorePunct: false, ignoreSpace: false } as Word.SearchOptions;
        const scope = input.preferSelection ? ctx.document.getSelection() : ctx.document.body;
        const found = scope.search(addinEscapeWordSearch(addinSearchPlan(input.original).start), opts);
        found.load('items');
        await ctx.sync();
        if (!found.items.length) return { ok: false as const, reason: 'The original text was not found. It may have changed since the suggestion was made.' };
        for (const r of found.items) r.insertText(input.replacement, 'Replace' as Word.InsertLocation.replace);
        await ctx.sync();
        return { ok: true as const, tracked, commented: false, replaced: found.items.length };
      }
      let target: Word.Range | null = null;
      if (input.preferSelection) target = await findQuote(ctx, ctx.document.getSelection(), input.original, 0);
      target ??= await findQuote(ctx, ctx.document.body, input.original, input.occurrence ?? 0);
      if (!target) return { ok: false as const, reason: 'The original text was not found. It may have changed since the suggestion was made.' };
      let commented = false;
      // A deletion leaves nothing to anchor a comment to, so comment on the text before deleting it.
      if (input.comment && caps.tracking && !input.replacement) {
        target.insertComment(input.comment);
        commented = true;
      }
      const inserted = target.insertText(input.replacement, 'Replace' as Word.InsertLocation.replace);
      if (input.comment && caps.tracking && input.replacement) {
        inserted.insertComment(input.comment);
        commented = true;
      }
      await ctx.sync();
      return { ok: true as const, tracked, commented };
    });
  } catch (e) {
    return { ok: false, reason: (e as Error).message || 'Word could not apply this change' };
  }
}
