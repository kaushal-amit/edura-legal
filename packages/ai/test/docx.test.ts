import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { Citation } from '@edura/shared';
import { markdownToDocx } from '../src/docx.js';

const MD = `# Liability Memo

## Summary

The cap is **USD 2,000,000** [[c:1]] and *New York* law governs [[c:2]].

1. First point
2. Second point
   - nested bullet

| Clause | Position |
| --- | --- |
| Liability | Capped [[c:1]] |

See [EDGAR](https://www.sec.gov/).
`;

const citations: Citation[] = [
  { index: 1, target: { kind: 'file', fileId: 'f1', fileName: 'MSA.pdf', chunkId: 'c1', page: 4 }, quote: 'shall not exceed USD 2,000,000', verification: 'verified' },
  { index: 2, target: { kind: 'source', sourceId: 'ecfr', title: 'Some rule', url: 'https://example.com/rule', snippetId: 's1' }, quote: 'governed by New York law', verification: 'partial' },
];

async function docXml(buf: Buffer) {
  const zip = await JSZip.loadAsync(buf);
  const doc = await zip.file('word/document.xml')!.async('string');
  const foot = await zip.file('word/footnotes.xml')?.async('string');
  return { doc, foot: foot ?? '' };
}

describe('markdownToDocx', () => {
  it('renders headings, lists, tables, emphasis and footnote citations', async () => {
    const buf = await markdownToDocx({ title: 'Liability Memo', markdown: MD, citations, includeCitations: true });
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    const { doc, foot } = await docXml(buf);
    expect(doc).toContain('Heading2');
    expect(doc).toContain('Title');
    expect(doc).toContain('<w:tbl>');
    expect(doc).toContain('<w:b/>');
    expect(doc).toContain('<w:i/>');
    expect(doc).toContain('<w:numPr>');
    expect(doc).toContain('w:footnoteReference');
    expect(doc).not.toContain('[[c:');
    expect(doc).toContain('Sources');
    expect(foot).toContain('MSA.pdf, p. 4');
    expect(foot).toContain('shall not exceed USD 2,000,000');
    // three markers => three footnote references
    expect((doc.match(/w:footnoteReference/g) ?? []).length).toBe(3);
  });

  it('removes markers when citations are excluded', async () => {
    const buf = await markdownToDocx({ title: 'Liability Memo', markdown: MD, citations, includeCitations: false });
    const { doc } = await docXml(buf);
    expect(doc).not.toContain('[[c:');
    expect(doc).not.toContain('w:footnoteReference');
    expect(doc).not.toContain('>Sources<');
    expect(doc).toContain('USD 2,000,000');
  });
});
