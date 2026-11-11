/**
 * Phase 6 — Collaborative editor: the Yjs document model on the server side.
 *
 * The editor binds Tiptap to the Y.XmlFragment `default` through y-prosemirror. These helpers read and write
 * that fragment with the same encoding y-prosemirror uses (element nodeName = node type, element attributes =
 * node attrs, inline text = Y.XmlText whose formatting attributes are the marks), so documents built here
 * (imports, restores) open in the editor unchanged. Documents always use `gc: false` so snapshots work.
 */
import * as Y from 'yjs';
import {
  DOCUMENT_FRAGMENT, SUGGESTION_DELETE_MARK, type DocMarkJSON, type DocNodeJSON,
} from '@edura/shared';

/** Origin used for server-made transactions (restores, imports). */
export const SERVER_ORIGIN = 'edura-server';

export function newYDoc(): Y.Doc {
  return new Y.Doc({ gc: false });
}

/** A `gc: false` doc loaded from a stored state (or empty). */
export function loadYDoc(state?: Uint8Array | Buffer | null): Y.Doc {
  const doc = newYDoc();
  if (state && state.byteLength) Y.applyUpdate(doc, toU8(state));
  return doc;
}

export function encodeYDoc(doc: Y.Doc): Buffer {
  return Buffer.from(Y.encodeStateAsUpdate(doc));
}

export function fragmentOf(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(DOCUMENT_FRAGMENT);
}

const toU8 = (b: Uint8Array | Buffer): Uint8Array => (b instanceof Uint8Array ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : b);

// ───────────────────────── JSON → Yjs ─────────────────────────

function marksToAttributes(marks: DocMarkJSON[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of marks ?? []) out[m.type] = m.attrs && Object.keys(m.attrs).length ? { ...m.attrs } : {};
  return out;
}

function appendNodes(parent: Y.XmlFragment | Y.XmlElement, nodes: DocNodeJSON[]): void {
  let i = 0;
  while (i < nodes.length) {
    const n = nodes[i]!;
    if (n.type === 'text') {
      // Consecutive text nodes become one Y.XmlText (as y-prosemirror does).
      const run: DocNodeJSON[] = [];
      while (i < nodes.length && nodes[i]!.type === 'text') { if (nodes[i]!.text) run.push(nodes[i]!); i++; }
      if (!run.length) continue;
      const text = new Y.XmlText();
      parent.insert(parent.length, [text]);
      text.applyDelta(run.map((t) => ({ insert: t.text!, attributes: marksToAttributes(t.marks) })), { sanitize: false });
      continue;
    }
    const el = new Y.XmlElement(n.type);
    parent.insert(parent.length, [el]);
    for (const [k, v] of Object.entries(n.attrs ?? {})) {
      if (v !== null && v !== undefined) el.setAttribute(k, v as string);
    }
    if (n.content?.length) appendNodes(el, n.content);
    i++;
  }
}

/** Appends ProseMirror JSON block nodes to the document's fragment (inside the caller's transaction or its own). */
export function appendContent(doc: Y.Doc, content: DocNodeJSON[]): void {
  doc.transact(() => appendNodes(fragmentOf(doc), content), SERVER_ORIGIN);
}

/** A new `gc: false` doc holding these block nodes. */
export function yDocFromContent(content: DocNodeJSON[]): Y.Doc {
  const doc = newYDoc();
  appendContent(doc, content.length ? content : [{ type: 'paragraph' }]);
  return doc;
}

/**
 * Replaces the whole document body with `content` in one transaction and returns the incremental update
 * (what a live collaboration server must apply). History stays intact (the old content is deleted, not lost).
 */
export function replaceContent(doc: Y.Doc, content: DocNodeJSON[]): Uint8Array {
  const before = Y.encodeStateVector(doc);
  doc.transact(() => {
    const frag = fragmentOf(doc);
    if (frag.length) frag.delete(0, frag.length);
    appendNodes(frag, content.length ? content : [{ type: 'paragraph' }]);
  }, SERVER_ORIGIN);
  return Y.encodeStateAsUpdate(doc, before);
}

/**
 * Applies a change to a stored state: returns the new full state, the incremental update (for live replicas)
 * and the new text projection.
 */
export function changeYDoc(state: Uint8Array | Buffer | null | undefined, change: (doc: Y.Doc) => void): { state: Buffer; update: Buffer; text: string } {
  const doc = loadYDoc(state);
  const before = Y.encodeStateVector(doc);
  change(doc);
  return { state: encodeYDoc(doc), update: Buffer.from(Y.encodeStateAsUpdate(doc, before)), text: yDocText(doc) };
}

// ───────────────────────── Yjs → JSON ─────────────────────────

function attributesToMarks(attrs: Record<string, unknown> | undefined): DocMarkJSON[] | undefined {
  if (!attrs) return undefined;
  const marks: DocMarkJSON[] = [];
  for (const [type, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    const a = typeof v === 'object' && v && Object.keys(v).length ? { ...(v as Record<string, unknown>) } : undefined;
    marks.push(a ? { type, attrs: a } : { type });
  }
  return marks.length ? marks : undefined;
}

function nodeToJSON(n: Y.XmlElement | Y.XmlText | Y.XmlHook): DocNodeJSON[] {
  if (n instanceof Y.XmlText) {
    const out: DocNodeJSON[] = [];
    for (const op of n.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
      if (typeof op.insert !== 'string' || !op.insert) continue;
      const marks = attributesToMarks(op.attributes);
      out.push(marks ? { type: 'text', text: op.insert, marks } : { type: 'text', text: op.insert });
    }
    return out;
  }
  if (n instanceof Y.XmlElement) {
    const node: DocNodeJSON = { type: n.nodeName };
    const attrs = n.getAttributes() as Record<string, unknown>;
    if (Object.keys(attrs).length) node.attrs = attrs;
    const content = n.toArray().flatMap((c) => nodeToJSON(c as Y.XmlElement | Y.XmlText));
    if (content.length) node.content = content;
    return [node];
  }
  return [];
}

/** The document as ProseMirror JSON (`{ type: 'doc', content }`). */
export function yDocToJSON(doc: Y.Doc): DocNodeJSON {
  const content = fragmentOf(doc).toArray().flatMap((c) => nodeToJSON(c as Y.XmlElement | Y.XmlText));
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

// ───────────────────────── Text projection ─────────────────────────

const TEXTBLOCKS = new Set(['paragraph', 'heading', 'codeBlock']);

/**
 * Plain-text projection for search and AI: one line per text block, blank lines between top-level blocks.
 * Pending suggestions read as if accepted (suggested insertions kept, suggested deletions dropped).
 * Keep in sync with apps/collab/src/model.ts.
 */
export function projectText(json: DocNodeJSON): string {
  const blocks: string[] = [];
  const inline = (nodes: DocNodeJSON[] | undefined): string => (nodes ?? []).map((n) => {
    if (n.type === 'text') return n.marks?.some((m) => m.type === SUGGESTION_DELETE_MARK) ? '' : (n.text ?? '');
    if (n.type === 'hardBreak') return '\n';
    return inline(n.content);
  }).join('');
  const walk = (n: DocNodeJSON, depth: number, prefix: string): void => {
    if (TEXTBLOCKS.has(n.type)) {
      const t = inline(n.content);
      blocks.push(prefix + t);
      return;
    }
    if (n.type === 'horizontalRule') { blocks.push('---'); return; }
    const kids = n.content ?? [];
    kids.forEach((c, i) => {
      let p = '';
      if (c.type === 'listItem') p = n.type === 'orderedList' ? `${Number(n.attrs?.start ?? 1) + i}. ` : '- ';
      walk(c, depth + 1, p ? '  '.repeat(Math.max(0, depth - 1)) + p : prefix);
      p = '';
    });
  };
  for (const top of json.content ?? []) {
    const start = blocks.length;
    walk(top, 1, '');
    if (blocks.length > start && top !== json.content![json.content!.length - 1]) blocks.push('');
  }
  return blocks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function yDocText(doc: Y.Doc): string {
  return projectText(yDocToJSON(doc));
}

// ───────────────────────── Snapshots ─────────────────────────

export function takeSnapshot(doc: Y.Doc): { snapshot: Buffer; state: Buffer } {
  return { snapshot: Buffer.from(Y.encodeSnapshot(Y.snapshot(doc))), state: encodeYDoc(doc) };
}

/**
 * Merges a stored state with another update (CRDT merge: concurrent writers never lose each other's changes).
 */
export function mergeStates(...states: (Uint8Array | Buffer | null | undefined)[]): Buffer {
  const list = states.filter((s): s is Uint8Array | Buffer => !!s && s.byteLength > 0).map(toU8);
  if (!list.length) return encodeYDoc(newYDoc());
  return Buffer.from(Y.mergeUpdates(list));
}

// ───────────────────────── Relative positions ─────────────────────────

export function encodeRelPos(type: Y.AbstractType<unknown>, index: number, assoc = 0): Buffer {
  return Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(type, index, assoc)));
}

/** Resolves an encoded Y.RelativePosition against a doc (null when its target was never in this doc). */
export function resolveRelPos(doc: Y.Doc, encoded: Uint8Array | Buffer | null | undefined): { type: Y.AbstractType<unknown>; index: number } | null {
  if (!encoded || !encoded.byteLength) return null;
  try {
    const abs = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(toU8(encoded)), doc);
    return abs ? { type: abs.type, index: abs.index } : null;
  } catch {
    return null;
  }
}

export { Y };
