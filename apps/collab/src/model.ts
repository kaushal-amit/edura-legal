/**
 * Plain-text projection of the editor's Yjs document (Y.XmlFragment `default`, y-prosemirror encoding).
 * Same rules as packages/ai/src/documents/model.ts `projectText`: one line per text block, blank lines between
 * top-level blocks, list items prefixed, pending suggestions read as accepted.
 */
import * as Y from 'yjs';

export const FRAGMENT = 'default';
const TEXTBLOCKS = new Set(['paragraph', 'heading', 'codeBlock']);
const DELETE_MARK = 'suggestionDelete';

function inline(el: Y.XmlElement): string {
  let out = '';
  for (const c of el.toArray()) {
    if (c instanceof Y.XmlText) {
      for (const op of c.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof op.insert === 'string' && !op.attributes?.[DELETE_MARK]) out += op.insert;
      }
    } else if (c instanceof Y.XmlElement) {
      out += c.nodeName === 'hardBreak' ? '\n' : inline(c);
    }
  }
  return out;
}

export function projectText(doc: Y.Doc): string {
  const blocks: string[] = [];
  const walk = (el: Y.XmlElement, depth: number, prefix: string): void => {
    if (TEXTBLOCKS.has(el.nodeName)) { blocks.push(prefix + inline(el)); return; }
    if (el.nodeName === 'horizontalRule') { blocks.push('---'); return; }
    const start = Number(el.getAttribute('start') ?? 1) || 1;
    el.toArray().forEach((c, i) => {
      if (!(c instanceof Y.XmlElement)) return;
      const p = c.nodeName === 'listItem' ? (el.nodeName === 'orderedList' ? `${start + i}. ` : '- ') : '';
      walk(c, depth + 1, p ? '  '.repeat(Math.max(0, depth - 1)) + p : prefix);
    });
  };
  const top = doc.getXmlFragment(FRAGMENT).toArray();
  top.forEach((n, i) => {
    if (!(n instanceof Y.XmlElement)) return;
    const before = blocks.length;
    walk(n, 1, '');
    if (blocks.length > before && i < top.length - 1) blocks.push('');
  });
  return blocks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
