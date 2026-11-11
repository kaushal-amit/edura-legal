/**
 * In-memory fake of the parts of the Word JavaScript API the task pane uses: Word.run, body/selection
 * ranges, search (with Word's 255-character limit), insertText('Replace') with tracked changes,
 * insertComment, expandTo, getRange, select, and changeTrackingMode. Objects are eager, so load()
 * and sync() are no-ops. Used only by the dev harness, never inside real Office.
 */
import { ADDIN_WORD_SEARCH_LIMIT } from '@edura/shared';
import { HarnessStore, type HarnessLogEntry } from './store';

export type SegKind = 'text' | 'ins' | 'del';
export interface Seg { id: number; text: string; kind: SegKind; change: number | null }
export interface FakeComment { id: number; text: string; quote: string; anchor: LiveRange; at: string }
interface LiveRange { start: number; end: number }

export const SAMPLE_DOCUMENT = [
  'MUTUAL NON-DISCLOSURE AGREEMENT',
  '',
  'This Mutual Non-Disclosure Agreement (the "Agreement") is made between Northwind Analytics Inc., a Delaware corporation ("Northwind"), and Contoso Legal LLP ("Contoso").',
  '',
  '1. Confidential Information',
  '1.1 "Confidential Information" means any information disclosed by either party that is marked as confidential or that a reasonable person would understand to be confidential.',
  '1.2 The Recipient shall keep the Confidential Information secret and shall not disclose it to any third party prior to obtaining the written consent of the Discloser.',
  '',
  '2. Term',
  '2.1 The obligations in this Agreement shall commence on the date of disclosure and continue for one (1) year.',
  '',
  '3. Remedies',
  '3.1 In the event that a party breaches this Agreement, the other party shall be entitled to seek injunctive relief pursuant to applicable law.',
  '',
  '4. Limitation of Liability',
  '4.1 Neither party shall be liable for any indirect or consequential loss, and the total liability of the Recipient shall be unlimited.',
  '',
  '5. Governing Law',
  '5.1 This Agreement is governed by the laws of the State of New York.',
].join('\n');

export class FakeWordDocument {
  readonly store = new HarnessStore();
  segs: Seg[] = [];
  comments: FakeComment[] = [];
  log: HarnessLogEntry[] = [];
  selection: LiveRange = { start: 0, end: 0 };
  trackMode: 'Off' | 'TrackAll' | 'TrackMineOnly' = 'Off';
  /** Harness toggle: pretend Word lacks WordApi 1.4 (no tracking / comments from add-ins). */
  legacyApi = false;
  fileName = 'Mutual NDA (harness).docx';
  private nextId = 1;
  private nextChange = 1;
  private live = new Set<LiveRange>();

  constructor(text = SAMPLE_DOCUMENT) { this.reset(text); }

  reset(text = SAMPLE_DOCUMENT): void {
    this.segs = [{ id: this.nextId++, text, kind: 'text', change: null }];
    this.comments = [];
    this.log = [];
    this.selection = { start: 0, end: 0 };
    this.trackMode = 'Off';
    this.live.clear();
    this.store.emit();
  }

  /** The document as Word reports it (insertions in, deletions out). */
  text(): string {
    return this.segs.filter((s) => s.kind !== 'del').map((s) => s.text).join('');
  }

  addLog(e: Omit<HarnessLogEntry, 'id' | 'at'>): void {
    this.log = [{ ...e, id: this.log.length + 1, at: new Date().toLocaleTimeString() }, ...this.log];
  }

  /** A range that shifts with later edits. */
  track(r: LiveRange): LiveRange {
    this.live.add(r);
    return r;
  }

  setSelection(start: number, end: number): void {
    this.selection = { start: Math.min(start, end), end: Math.max(start, end) };
    this.store.emit();
  }

  /** Split segments so live offsets `at` fall on boundaries; returns nothing. */
  private splitAt(at: number): void {
    let pos = 0;
    for (let i = 0; i < this.segs.length; i++) {
      const s = this.segs[i]!;
      if (s.kind === 'del') continue;
      if (at > pos && at < pos + s.text.length) {
        const k = at - pos;
        this.segs.splice(i, 1,
          { ...s, text: s.text.slice(0, k) },
          { ...s, id: this.nextId++, text: s.text.slice(k) });
        return;
      }
      pos += s.text.length;
    }
  }

  replace(start: number, end: number, text: string): LiveRange {
    this.splitAt(start);
    this.splitAt(end);
    const tracked = this.trackMode !== 'Off';
    const change = this.nextChange++;
    let pos = 0;
    let insertAt = -1;
    const deleted: string[] = [];
    const next: Seg[] = [];
    for (const s of this.segs) {
      if (s.kind === 'del') { next.push(s); continue; }
      const covered = pos >= start && pos + s.text.length <= end && s.text.length > 0 && end > start;
      if (pos === start && insertAt < 0 && !covered) insertAt = next.length;
      if (covered) {
        deleted.push(s.text);
        if (tracked && s.kind === 'text') next.push({ ...s, kind: 'del', change });
        if (insertAt < 0) insertAt = next.length;
        else insertAt = next.length;
      } else {
        next.push(s);
      }
      pos += s.text.length;
    }
    if (insertAt < 0) insertAt = next.length;
    if (text) next.splice(insertAt, 0, { id: this.nextId++, text, kind: tracked ? 'ins' : 'text', change: tracked ? change : null });
    this.segs = next.filter((s) => s.text.length > 0);
    // Shift live ranges.
    const delta = text.length - (end - start);
    for (const r of this.live) {
      if (r.start >= end) { r.start += delta; r.end += delta; } else if (r.end > start) {
        r.start = Math.min(r.start, start);
        r.end = Math.max(start + text.length, r.end + delta);
      }
    }
    const sel = this.selection;
    if (sel.start >= end) this.selection = { start: sel.start + delta, end: sel.end + delta };
    this.addLog({
      kind: deleted.join('') && text ? 'replace' : text ? 'insert' : 'delete',
      tracked, deleted: deleted.join(''), inserted: text,
    });
    this.store.emit();
    return this.track({ start, end: start + text.length });
  }

  addComment(r: LiveRange, text: string): FakeComment {
    const c: FakeComment = { id: this.comments.length + 1, text, quote: this.text().slice(r.start, r.end), anchor: this.track({ ...r }), at: new Date().toLocaleTimeString() };
    this.comments = [...this.comments, c];
    this.addLog({ kind: 'comment', detail: text, inserted: c.quote });
    this.store.emit();
    return c;
  }

  search(scope: LiveRange, raw: string, matchCase: boolean): LiveRange[] {
    if (raw.length > ADDIN_WORD_SEARCH_LIMIT) {
      this.addLog({ kind: 'search-error', detail: `Search string of ${raw.length} characters refused (limit ${ADDIN_WORD_SEARCH_LIMIT})` });
      this.store.emit();
      const err = new Error('SearchStringInvalidOrTooLong: the search string is longer than 255 characters.') as Error & { code: string };
      err.code = 'SearchStringInvalidOrTooLong';
      throw err;
    }
    const q = raw.replace(/\^\^/g, '^');
    if (!q) return [];
    const hay = this.text().slice(scope.start, scope.end);
    const a = matchCase ? hay : hay.toLowerCase();
    const b = matchCase ? q : q.toLowerCase();
    const out: LiveRange[] = [];
    let i = a.indexOf(b);
    while (i >= 0) {
      out.push(this.track({ start: scope.start + i, end: scope.start + i + q.length }));
      i = a.indexOf(b, i + b.length);
    }
    return out;
  }
}

// ───────────────────────── Word API shapes ─────────────────────────

class FakeRange {
  constructor(protected doc: FakeWordDocument, protected r: LiveRange) {}
  get bounds(): LiveRange { return this.r; }
  get text(): string { return this.doc.text().slice(this.bounds.start, this.bounds.end); }
  get isEmpty(): boolean { return this.bounds.end <= this.bounds.start; }
  load(): this { return this; }
  track(): this { return this; }
  untrack(): this { return this; }
  search(q: string, opts?: { matchCase?: boolean }) {
    const items = this.doc.search(this.bounds, q, opts?.matchCase === true).map((r) => new FakeRange(this.doc, r));
    return { items, load() { return this; }, get first() { return items[0]; } };
  }
  insertText(text: string, location: string): FakeRange {
    const b = this.bounds;
    if (location === 'Replace') return new FakeRange(this.doc, this.doc.replace(b.start, b.end, text));
    if (location === 'End' || location === 'After') return new FakeRange(this.doc, this.doc.replace(b.end, b.end, text));
    if (location === 'Start' || location === 'Before') return new FakeRange(this.doc, this.doc.replace(b.start, b.start, text));
    throw new Error(`insertText location ${location} is not supported by the harness`);
  }
  insertComment(text: string) {
    if (this.doc.legacyApi) throw new Error('ApiNotFound: insertComment requires WordApi 1.4');
    const c = this.doc.addComment(this.bounds, text);
    return { id: String(c.id), load() { return this; } };
  }
  select(): void {
    const b = this.bounds;
    this.doc.selection = { start: b.start, end: b.end };
    this.doc.addLog({ kind: 'select', detail: this.text.slice(0, 120) });
    this.doc.store.emit();
  }
  expandTo(other: FakeRange): FakeRange {
    const a = this.bounds; const b = other.bounds;
    return new FakeRange(this.doc, this.doc.track({ start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) }));
  }
  getRange(loc?: string): FakeRange {
    const b = this.bounds;
    if (loc === 'Start') return new FakeRange(this.doc, this.doc.track({ start: b.start, end: b.start }));
    if (loc === 'End') return new FakeRange(this.doc, this.doc.track({ start: b.end, end: b.end }));
    return new FakeRange(this.doc, this.doc.track({ ...b }));
  }
}

class FakeBody extends FakeRange {
  constructor(doc: FakeWordDocument) { super(doc, { start: 0, end: 0 }); }
  override get bounds(): LiveRange { return { start: 0, end: this.doc.text().length }; }
}

export function createFakeWord(doc: FakeWordDocument) {
  const context = () => ({
    document: {
      body: new FakeBody(doc),
      getSelection: () => new FakeRange(doc, doc.track({ ...doc.selection })),
      get changeTrackingMode() { return doc.trackMode; },
      set changeTrackingMode(v: string) {
        if (doc.legacyApi) throw new Error('ApiNotFound: changeTrackingMode requires WordApi 1.4');
        const mode = v === 'TrackAll' || v === 'TrackMineOnly' ? v : 'Off';
        if (mode !== doc.trackMode) {
          doc.trackMode = mode;
          doc.addLog({ kind: 'tracking', detail: `Track changes: ${mode}` });
          doc.store.emit();
        }
      },
      load() { return this; },
    },
    trackedObjects: { add() {}, remove() {} },
    sync: async () => { await new Promise((r) => setTimeout(r, 15)); },
  });
  return {
    run: async <T>(cb: (ctx: ReturnType<typeof context>) => Promise<T>): Promise<T> => cb(context()),
    ChangeTrackingMode: { off: 'Off', trackAll: 'TrackAll', trackMineOnly: 'TrackMineOnly' },
    InsertLocation: { replace: 'Replace', start: 'Start', end: 'End', before: 'Before', after: 'After' },
    RangeLocation: { whole: 'Whole', start: 'Start', end: 'End' },
  };
}
