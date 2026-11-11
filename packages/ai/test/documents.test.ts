/**
 * Phase 6 — collaborative editor: Yjs model helpers, .docx import (tracked changes → suggestions, comments →
 * anchored threads) and export (suggestions → w:ins / w:del, comments, citations → footnotes), AI action mocks.
 */
import JSZip from 'jszip';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import type { DocNodeJSON } from '@edura/shared';
import {
  appendContent, encodeRelPos, encodeYDoc, exportDocumentDocx, fragmentOf, importDocumentDocx, loadYDoc, markdownToDocNodes,
  mergeStates, mockDocumentAction, projectText, replaceContent, resolveRelPos, takeSnapshot, yDocFromContent, yDocText, yDocToJSON,
} from '../src/modules/documents.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';

async function makeDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Services Agreement</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">The Supplier </w:t></w:r><w:del w:id="1" w:author="Alice Lawyer" w:date="2024-05-01T10:00:00Z"><w:r><w:delText>shall</w:delText></w:r></w:del><w:ins w:id="2" w:author="Alice Lawyer" w:date="2024-05-01T10:00:00Z"><w:r><w:t>must</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> deliver the </w:t></w:r><w:commentRangeStart w:id="0"/><w:r><w:rPr><w:b/></w:rPr><w:t>Services</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:t xml:space="preserve"> on time.</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Second item</w:t></w:r></w:p>
<w:sectPr/></w:body></w:document>`);
  zip.file('word/numbering.xml', `<?xml version="1.0"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  zip.file('word/comments.xml', `<?xml version="1.0"?><w:comments ${W}>
<w:comment w:id="0" w:author="Bob Partner" w:date="2024-05-02T09:00:00Z"><w:p w14:paraId="00000001"><w:r><w:t>Define the Services.</w:t></w:r></w:p></w:comment>
<w:comment w:id="1" w:author="Alice Lawyer" w:date="2024-05-02T10:00:00Z"><w:p w14:paraId="00000002"><w:r><w:t>Done in Schedule 1.</w:t></w:r></w:p></w:comment>
</w:comments>`);
  zip.file('word/commentsExtended.xml', `<?xml version="1.0"?><w15:commentsEx ${W}><w15:commentEx w15:paraId="00000001" w15:done="1"/><w15:commentEx w15:paraId="00000002" w15:paraIdParent="00000001" w15:done="0"/></w15:commentsEx>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const marksOf = (json: DocNodeJSON, text: string) => {
  let found: DocNodeJSON | null = null;
  const walk = (n: DocNodeJSON) => { if (n.type === 'text' && n.text === text) found = n; n.content?.forEach(walk); };
  walk(json);
  return (found as DocNodeJSON | null)?.marks?.map((m) => m.type) ?? null;
};

describe('document model', () => {
  it('round-trips ProseMirror JSON through Yjs and projects text', () => {
    const content: DocNodeJSON[] = [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Bold', marks: [{ type: 'bold' }] }, { type: 'text', text: ' plain' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] }] },
    ];
    const doc = yDocFromContent(content);
    expect(doc.gc).toBe(false);
    const json = yDocToJSON(doc);
    expect(json.content).toEqual(content);
    expect(yDocText(doc)).toBe('Title\n\nBold plain\n\n- one');
  });

  it('projects pending suggestions as accepted', () => {
    expect(projectText({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'keep ' }, { type: 'text', text: 'old', marks: [{ type: 'suggestionDelete', attrs: { id: 'x' } }] },
      { type: 'text', text: 'new', marks: [{ type: 'suggestionInsert', attrs: { id: 'y' } }] },
    ] }] })).toBe('keep new');
  });

  it('restores content as a new version and merges concurrent states', () => {
    const doc = yDocFromContent([{ type: 'paragraph', content: [{ type: 'text', text: 'version one' }] }]);
    const snap = takeSnapshot(doc);
    replaceContent(doc, [{ type: 'paragraph', content: [{ type: 'text', text: 'version two' }] }]);
    expect(yDocText(doc)).toBe('version two');
    // Restore: the snapshot's content replaces the body; the result is an incremental update.
    const old = yDocToJSON(loadYDoc(snap.state));
    const update = replaceContent(doc, old.content ?? []);
    expect(update.byteLength).toBeGreaterThan(0);
    expect(yDocText(doc)).toBe('version one');
    // A concurrent writer (another replica) appends a paragraph; merging both states keeps both changes.
    const other = loadYDoc(snap.state);
    appendContent(other, [{ type: 'paragraph', content: [{ type: 'text', text: 'concurrent' }] }]);
    const merged = loadYDoc(mergeStates(encodeYDoc(doc), encodeYDoc(other)));
    expect(yDocText(merged)).toContain('version one');
    expect(yDocText(merged)).toContain('concurrent');
  });

  it('encodes and resolves relative positions that survive edits', () => {
    const doc = yDocFromContent([{ type: 'paragraph', content: [{ type: 'text', text: 'hello world' }] }]);
    const text = (fragmentOf(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const pos = encodeRelPos(text as unknown as Y.AbstractType<unknown>, 6);
    text.insert(0, 'well, ');
    const abs = resolveRelPos(doc, pos);
    expect(abs?.index).toBe(12);
    expect(text.toString().slice(abs!.index)).toBe('world');
  });
});

describe('docx import', () => {
  it('imports headings, lists, tracked changes as suggestions and comments as anchored threads', async () => {
    const imp = await importDocumentDocx(await makeDocx(), 'MSA draft.docx');
    expect(imp.title).toBe('MSA draft');
    expect(imp.content[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    expect(imp.content.find((n) => n.type === 'orderedList')?.content).toHaveLength(2);
    expect(imp.suggestions).toBe(2);
    const doc: DocNodeJSON = { type: 'doc', content: imp.content };
    expect(marksOf(doc, 'shall')).toEqual(['suggestionDelete']);
    expect(marksOf(doc, 'must')).toEqual(['suggestionInsert']);
    expect(marksOf(doc, 'Services')).toEqual(['bold']); // the temporary comment attribute is stripped
    expect(imp.text).toContain('The Supplier must deliver the Services on time.');

    expect(imp.comments).toHaveLength(2);
    const root = imp.comments.find((c) => c.key === '0')!;
    const reply = imp.comments.find((c) => c.key === '1')!;
    expect(root).toMatchObject({ author: 'Bob Partner', body: 'Define the Services.', resolved: true, quote: 'Services', parentKey: null });
    expect(reply).toMatchObject({ parentKey: '0', anchorStart: null });
    // The anchor resolves against the imported state to exactly the commented word.
    const y = loadYDoc(imp.state);
    const s = resolveRelPos(y, root.anchorStart)!;
    const e = resolveRelPos(y, root.anchorEnd)!;
    expect(s.type).toBe(e.type);
    expect((s.type as Y.XmlText).toString().replace(/<[^>]+>/g, '').length).toBeGreaterThan(0);
    const plain = (s.type as Y.XmlText).toDelta().map((op: { insert: string }) => op.insert).join('');
    expect(plain.slice(s.index, e.index)).toBe('Services');
  });

  it('rejects files that are not .docx', async () => {
    await expect(importDocumentDocx(Buffer.from('not a zip'))).rejects.toThrow(/not a valid/);
  });
});

describe('docx export', () => {
  it('writes suggestions as tracked changes, comments with replies, and citations as footnotes', async () => {
    const imp = await importDocumentDocx(await makeDocx());
    const doc = loadYDoc(imp.state);
    appendContent(doc, markdownToDocNodes('The term is five years. [[c:1]]', [{
      index: 1, quote: 'five years', verification: 'verified',
      target: { kind: 'file', fileId: '00000000-0000-0000-0000-000000000001', fileName: 'MSA.pdf', chunkId: 'c1', page: 3 },
    }]));
    const root = imp.comments.find((c) => !c.parentKey)!;
    const buf = await exportDocumentDocx({
      title: 'Export', state: encodeYDoc(doc),
      comments: [
        { id: 'r', threadId: null, authorName: 'Bob Partner', body: root.body, resolved: false, createdAt: new Date(), anchorStart: root.anchorStart, anchorEnd: root.anchorEnd },
        { id: 'p', threadId: 'r', authorName: 'Alice Lawyer', body: 'Agreed.', resolved: false, createdAt: new Date(), anchorStart: null, anchorEnd: null },
        { id: 'o', threadId: null, authorName: 'Carol', body: 'Orphan', resolved: true, createdAt: new Date(), anchorStart: null, anchorEnd: null },
      ],
    });
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toMatch(/<w:ins [^>]*w:author="Alice Lawyer"/);
    expect(xml).toMatch(/<w:del [^>]*w:author="Alice Lawyer"/);
    expect(xml).toContain('<w:delText');
    expect(xml).toMatch(/<w:commentRangeStart w:id="0"\/>/);
    expect(xml).toMatch(/<w:commentRangeStart w:id="0"\/>(?:(?!commentRangeEnd).)*Services(?:(?!commentRangeStart).)*<w:commentRangeEnd w:id="0"\/>/s);
    expect(xml).toContain('w:footnoteReference');
    const comments = await zip.file('word/comments.xml')!.async('string');
    expect(comments).toContain('Define the Services.');
    expect(comments).toContain('Agreed.');
    expect(comments).toContain('Orphan');
    const footnotes = await zip.file('word/footnotes.xml')!.async('string');
    expect(footnotes).toContain('MSA.pdf');

    // Round trip: re-importing the export yields the same suggestions and the anchored comment.
    const again = await importDocumentDocx(buf);
    expect(again.suggestions).toBe(2);
    expect(again.text).toContain('The Supplier must deliver the Services on time.');
    expect(again.comments.find((c) => c.body === 'Define the Services.')?.quote).toBe('Services');
  });
});

describe('AI action mocks and markdown conversion', () => {
  it('produces deterministic results', () => {
    expect(mockDocumentAction('rewrite', 'The Supplier shall deliver prior to Friday.')).toBe('The Supplier must deliver before Friday.');
    expect(mockDocumentAction('shorten', 'One. Two. Three. Four.').split('.').length).toBeLessThan(5);
    expect(mockDocumentAction('explain', 'The Supplier shall deliver.')).toMatch(/^In plain terms/);
  });

  it('turns markers into citation marks', () => {
    const nodes = markdownToDocNodes('## Term\n\nIt lasts **five** years. [[c:1]]\n\n- a\n- b', [{
      index: 1, quote: 'q', verification: 'partial', target: { kind: 'source', sourceId: 's', title: 'Case', url: 'https://x.test', snippetId: 'n' },
    }]);
    expect(nodes[0]).toMatchObject({ type: 'heading', attrs: { level: 2 } });
    const cite = nodes[1]!.content!.find((n) => n.marks?.some((m) => m.type === 'citation'));
    expect(cite?.text).toBe('[1]');
    expect(cite?.marks?.[0]?.attrs).toMatchObject({ index: 1, url: 'https://x.test', verification: 'partial' });
    expect(nodes[2]?.type).toBe('bulletList');
  });
});
