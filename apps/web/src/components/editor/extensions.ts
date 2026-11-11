/**
 * Phase 6 — collaborative editor extensions (our own; no Tiptap Pro):
 * - suggestion marks (insert / delete) and a suggestion-mode plugin that turns edits into suggestions;
 * - accept / reject commands (one suggestion, or all by an author);
 * - a citation mark for cited drafts;
 * - comment highlights resolved from Y.RelativePosition anchors.
 */
import { Extension, Mark, mergeAttributes, type Editor } from '@tiptap/react';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode, Slice } from '@tiptap/pm/model';
import { Mapping, ReplaceStep } from '@tiptap/pm/transform';
import * as Y from 'yjs';
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from 'y-prosemirror';
import {
  CITATION_MARK, DOCUMENT_FRAGMENT, SUGGESTION_DELETE_MARK, SUGGESTION_INSERT_MARK, type SuggestionAttrs,
} from '@edura/shared';

export const SKIP_META = 'edura-suggestion-skip';

// ───────────────────────── Marks ─────────────────────────

const suggestionAttributes = {
  id: { default: null, rendered: false },
  authorId: { default: null, rendered: false },
  authorName: { default: '', rendered: false },
  createdAt: { default: null, rendered: false },
};

function suggestionHtml(kind: 'insert' | 'delete', attrs: Record<string, unknown>, extra: Record<string, unknown>) {
  const who = String(attrs.authorName || 'Someone');
  return mergeAttributes(extra, {
    'data-suggestion': kind, 'data-suggestion-id': attrs.id, 'data-author': who,
    class: kind === 'insert' ? 'sugg-ins' : 'sugg-del',
    title: `${who} suggested ${kind === 'insert' ? 'adding' : 'deleting'} this`,
  });
}

export const SuggestionInsert = Mark.create({
  name: SUGGESTION_INSERT_MARK,
  inclusive: false,
  addAttributes: () => suggestionAttributes,
  parseHTML: () => [{ tag: 'ins[data-suggestion]' }],
  renderHTML: ({ mark, HTMLAttributes }) => ['ins', suggestionHtml('insert', mark.attrs, HTMLAttributes), 0],
});

export const SuggestionDelete = Mark.create({
  name: SUGGESTION_DELETE_MARK,
  inclusive: false,
  addAttributes: () => suggestionAttributes,
  parseHTML: () => [{ tag: 'del[data-suggestion]' }],
  renderHTML: ({ mark, HTMLAttributes }) => ['del', suggestionHtml('delete', mark.attrs, HTMLAttributes), 0],
});

export const Citation = Mark.create({
  name: CITATION_MARK,
  inclusive: false,
  excludes: '_',
  addAttributes: () => ({
    index: { default: 0, rendered: false },
    label: { default: '', rendered: false },
    quote: { default: '', rendered: false },
    fileId: { default: null, rendered: false },
    chunkId: { default: null, rendered: false },
    page: { default: null, rendered: false },
    url: { default: null, rendered: false },
    verification: { default: null, rendered: false },
  }),
  parseHTML: () => [{ tag: 'sup[data-citation]' }],
  renderHTML: ({ mark, HTMLAttributes }) => {
    const a = mark.attrs as Record<string, unknown>;
    const title = `${a.label || 'Source'}${a.quote ? ` — "${String(a.quote).slice(0, 300)}"` : ''}${a.verification ? ` (${a.verification})` : ''}`;
    return ['sup', mergeAttributes(HTMLAttributes, {
      'data-citation': a.index, 'data-verification': a.verification ?? 'unchecked', class: 'doc-cite', title,
    }), 0];
  },
});

// ───────────────────────── Suggestion mode ─────────────────────────

export interface SuggestionUser { id: string; name: string }
export interface SuggestionModeStorage { enabled: boolean; user: SuggestionUser | null }

let seq = 0;
const newId = () => `s-${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function insertMarkAt(doc: PMNode, pos: number, user: SuggestionUser): SuggestionAttrs | null {
  // Reuse the id of an adjacent suggestion by the same author, so one burst of typing is one suggestion.
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  const before = $pos.nodeBefore;
  const m = before?.marks.find((x) => x.type.name === SUGGESTION_INSERT_MARK && x.attrs.authorId === user.id);
  return m ? (m.attrs as SuggestionAttrs) : null;
}

/**
 * Turns user edits into suggestions: inserted text gets a suggestionInsert mark; deleted text is put back with a
 * suggestionDelete mark (deleting your own pending insertion really deletes it). Remote (Yjs) changes,
 * accept / reject and structural edits without text (splitting / joining paragraphs) pass through.
 */
function suggestionPlugin(storage: SuggestionModeStorage): Plugin {
  return new Plugin({
    key: new PluginKey('edura-suggestion-mode'),
    appendTransaction(transactions, oldState, newState) {
      if (!storage.enabled || !storage.user) return null;
      const user = storage.user;
      const relevant = transactions.filter((t) => t.docChanged);
      if (!relevant.length) return null;
      if (relevant.some((t) => t.getMeta(SKIP_META) || t.getMeta(ySyncPluginKey) || t.getMeta('y-sync$'))) return null;

      // Collect inserted ranges and deleted slices, mapped to positions in newState.doc.
      const inserted: { from: number; to: number }[] = [];
      const deleted: { pos: number; slice: Slice; backward: boolean }[] = [];
      for (const tr of relevant) {
        for (let i = 0; i < tr.steps.length; i++) {
          const step = tr.steps[i];
          if (!(step instanceof ReplaceStep)) continue;
          const rest = new Mapping();
          for (let j = i + 1; j < tr.steps.length; j++) rest.appendMap(tr.steps[j]!.getMap());
          for (const later of relevant.slice(relevant.indexOf(tr) + 1)) rest.appendMapping(later.mapping);
          const { from, to, slice } = step as unknown as { from: number; to: number; slice: Slice };
          const docBefore = tr.docs[i]!;
          if (to > from) {
            const removed = docBefore.slice(from, to);
            if (removed.content.textBetween(0, removed.content.size, '', '').length) {
              const sel = oldState.selection;
              deleted.push({ pos: rest.map(from, -1), slice: removed, backward: sel.empty && sel.from === to });
            }
          }
          if (slice.size) inserted.push({ from: rest.map(from, -1), to: rest.map(from + slice.size, 1) });
        }
      }
      if (!inserted.length && !deleted.length) return null;

      const schema = newState.schema;
      const insType = schema.marks[SUGGESTION_INSERT_MARK]!;
      const delType = schema.marks[SUGGESTION_DELETE_MARK]!;
      const tr = newState.tr;
      tr.setMeta(SKIP_META, true);

      for (const r of inserted) {
        if (r.to <= r.from) continue;
        const reuse = insertMarkAt(tr.doc, r.from, user);
        const attrs: SuggestionAttrs = reuse ?? { id: newId(), authorId: user.id, authorName: user.name, createdAt: new Date().toISOString() };
        tr.removeMark(r.from, r.to, delType);
        tr.addMark(r.from, r.to, insType.create(attrs));
      }

      let cursor: number | null = null;
      for (const d of [...deleted].sort((a, b) => b.pos - a.pos)) {
        const pos = d.pos;
        const before = tr.doc.content.size;
        tr.replace(pos, pos, d.slice);
        const end = pos + (tr.doc.content.size - before);
        // Own pending insertions are really deleted; text already marked deleted stays as it was.
        const ownInserted: { from: number; to: number }[] = [];
        const toMark: { from: number; to: number }[] = [];
        tr.doc.nodesBetween(pos, end, (node, p) => {
          if (!node.isText) return;
          const s = Math.max(p, pos); const e = Math.min(p + node.nodeSize, end);
          if (node.marks.some((m) => m.type === insType && m.attrs.authorId === user.id)) ownInserted.push({ from: s, to: e });
          else if (!node.marks.some((m) => m.type === delType)) toMark.push({ from: s, to: e });
        });
        // Join an adjacent deletion by the same author (repeated Backspace / Delete is one suggestion).
        const near = [tr.doc.resolve(pos).nodeBefore, tr.doc.resolve(Math.min(end, tr.doc.content.size)).nodeAfter]
          .flatMap((n) => n?.marks ?? []).find((m) => m.type === delType && m.attrs.authorId === user.id);
        const delAttrs: SuggestionAttrs = near
          ? (near.attrs as SuggestionAttrs)
          : { id: newId(), authorId: user.id, authorName: user.name, createdAt: new Date().toISOString() };
        for (const m of toMark) tr.addMark(m.from, m.to, delType.create(delAttrs));
        let removed = 0;
        for (const o of ownInserted.sort((a, b) => b.from - a.from)) { tr.delete(o.from, o.to); removed += o.to - o.from; }
        const newEnd = end - removed;
        if (cursor === null) cursor = d.backward ? pos : newEnd;
      }
      if (cursor !== null && deleted.length && !inserted.length) {
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, Math.min(cursor, tr.doc.content.size)))));
      }
      return tr.docChanged || tr.selectionSet ? tr : null;
    },
  });
}

export interface SuggestionInfo {
  id: string;
  kind: 'insert' | 'delete';
  authorId: string | null;
  authorName: string;
  createdAt: string | null;
  text: string;
  from: number;
}

/** Pending suggestions in document order (grouped by id and kind). */
export function listSuggestions(doc: PMNode): SuggestionInfo[] {
  const out = new Map<string, SuggestionInfo>();
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const m of node.marks) {
      const kind = m.type.name === SUGGESTION_INSERT_MARK ? 'insert' : m.type.name === SUGGESTION_DELETE_MARK ? 'delete' : null;
      if (!kind) continue;
      const key = `${kind}:${m.attrs.id}`;
      const cur = out.get(key);
      if (cur) cur.text += node.text ?? '';
      else out.set(key, { id: String(m.attrs.id), kind, authorId: m.attrs.authorId ?? null, authorName: m.attrs.authorName || 'Someone', createdAt: m.attrs.createdAt ?? null, text: node.text ?? '', from: pos });
    }
  });
  return [...out.values()].sort((a, b) => a.from - b.from);
}

function rangesOf(doc: PMNode, typeName: string, match: (attrs: Record<string, unknown>) => boolean): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.isText && node.marks.some((m) => m.type.name === typeName && match(m.attrs))) out.push({ from: pos, to: pos + node.nodeSize });
  });
  return out;
}

/** Accept or reject suggestions matching `match` (one id, or everything by an author). */
export function resolveSuggestions(editor: Editor, accept: boolean, match: (attrs: Record<string, unknown>) => boolean): boolean {
  const { state } = editor;
  const tr = state.tr.setMeta(SKIP_META, true);
  const ins = state.schema.marks[SUGGESTION_INSERT_MARK]!;
  const del = state.schema.marks[SUGGESTION_DELETE_MARK]!;
  const insRanges = rangesOf(state.doc, SUGGESTION_INSERT_MARK, match);
  const delRanges = rangesOf(state.doc, SUGGESTION_DELETE_MARK, match);
  // Mark removals first (positions unchanged), then deletions from the end.
  for (const r of accept ? insRanges : delRanges) {
    state.doc.nodesBetween(r.from, r.to, (node, pos) => {
      if (!node.isText) return;
      const m = node.marks.find((x) => x.type === (accept ? ins : del) && match(x.attrs));
      if (m) tr.removeMark(Math.max(pos, r.from), Math.min(pos + node.nodeSize, r.to), m);
    });
  }
  for (const r of [...(accept ? delRanges : insRanges)].sort((a, b) => b.from - a.from)) tr.delete(r.from, r.to);
  if (!tr.docChanged) return false;
  editor.view.dispatch(tr);
  return true;
}

export const SuggestionMode = Extension.create<Record<string, never>, SuggestionModeStorage>({
  name: 'suggestionMode',
  addStorage: () => ({ enabled: false, user: null }),
  addProseMirrorPlugins() {
    return [suggestionPlugin(this.storage)];
  },
});

// ───────────────────────── Comment anchors ─────────────────────────

export interface CommentAnchor { id: string; start: string | null; end: string | null; resolved: boolean }

interface CommentStorage { anchors: CommentAnchor[]; active: string | null; ydoc: Y.Doc | null; showResolved: boolean }

const commentKey = new PluginKey<DecorationSet>('edura-comments');

function decodeRel(b64: string | null): Y.RelativePosition | null {
  if (!b64) return null;
  try {
    const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return Y.decodeRelativePosition(bytes);
  } catch {
    return null;
  }
}

function encodeRel(rel: Y.RelativePosition): string {
  const bytes = Y.encodeRelativePosition(rel);
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s);
}

function ySync(state: EditorState): { type: Y.XmlFragment; mapping: Map<unknown, unknown>; doc: Y.Doc } | null {
  const st = ySyncPluginKey.getState(state) as { type?: Y.XmlFragment; binding?: { mapping: Map<unknown, unknown> }; doc?: Y.Doc } | undefined;
  if (!st?.type || !st.binding) return null;
  return { type: st.type, mapping: st.binding.mapping, doc: st.type.doc! };
}

/** Absolute ProseMirror range of a comment anchor (null when its text was deleted or not loaded yet). */
export function anchorRange(state: EditorState, a: Pick<CommentAnchor, 'start' | 'end'>): { from: number; to: number } | null {
  const y = ySync(state);
  const s = decodeRel(a.start); const e = decodeRel(a.end);
  if (!y || !s || !e) return null;
  const from = relativePositionToAbsolutePosition(y.doc, y.type, s, y.mapping as never);
  const to = relativePositionToAbsolutePosition(y.doc, y.type, e, y.mapping as never);
  if (from === null || to === null || to <= from) return null;
  return { from, to };
}

/** Encodes the current selection as comment anchors (base64 Y.RelativePosition). */
export function selectionAnchor(state: EditorState): { start: string; end: string; quote: string } | null {
  const y = ySync(state);
  const { from, to } = state.selection;
  if (!y || from === to) return null;
  const start = absolutePositionToRelativePosition(from, y.type, y.mapping as never);
  let end = absolutePositionToRelativePosition(to, y.type, y.mapping as never);
  // End anchors stick to the text before them (assoc -1), so typing right after the range does not extend it.
  const abs = Y.createAbsolutePositionFromRelativePosition(end, y.doc);
  if (abs && abs.index > 0) end = Y.createRelativePositionFromTypeIndex(abs.type, abs.index, -1);
  return { start: encodeRel(start), end: encodeRel(end), quote: state.doc.textBetween(from, to, ' ').slice(0, 2000) };
}

export const CommentHighlights = Extension.create<Record<string, never>, CommentStorage>({
  name: 'commentHighlights',
  addStorage: () => ({ anchors: [], active: null, ydoc: null, showResolved: false }),
  addProseMirrorPlugins() {
    const storage = this.storage;
    return [new Plugin({
      key: commentKey,
      props: {
        decorations(state) {
          const decos: Decoration[] = [];
          for (const a of storage.anchors) {
            if (a.resolved && !storage.showResolved) continue;
            const r = anchorRange(state, a);
            if (!r) continue;
            decos.push(Decoration.inline(r.from, r.to, {
              class: `doc-comment${a.id === storage.active ? ' doc-comment-active' : ''}${a.resolved ? ' doc-comment-resolved' : ''}`,
              'data-comment-id': a.id,
            }));
          }
          return DecorationSet.create(state.doc, decos);
        },
        handleClick(view, pos) {
          const el = view.domAtPos(pos).node as HTMLElement | null;
          const host = (el?.nodeType === 3 ? el.parentElement : el)?.closest?.('[data-comment-id]') as HTMLElement | null;
          const id = host?.getAttribute('data-comment-id');
          if (id) view.dom.dispatchEvent(new CustomEvent('edura-comment-click', { detail: id, bubbles: true }));
          return false;
        },
      },
    })];
  },
});

/** Re-render decorations after comments or the active comment change. */
export function refreshDecorations(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(SKIP_META, true).setMeta('edura-comments-refresh', true));
}

export { DOCUMENT_FRAGMENT };
