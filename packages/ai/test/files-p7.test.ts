import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { PDFDocument } from 'pdf-lib';
import type { Citation } from '@edura/shared';
import { generateFile, generatePdf, generatePptx, generateXlsx, markdownBlocks, markdownToOutline, winAnsi } from '../src/files-p7.js';

const MD = `# Findings

The supplier may terminate on 30 days notice. The cap is 2x fees [[c:1]].

## Risks

- Uncapped indemnity [[c:2]]
- Auto-renewal: 12 months

| Clause | Risk |
| --- | --- |
| Liability | High |
| Term | Low |
`;
const CITES: Citation[] = [
  { index: 1, target: { kind: 'file', fileId: 'f1', fileName: 'msa.pdf', chunkId: 'c1', page: 4 }, quote: 'cap is 2x fees', verification: 'verified' },
  { index: 2, target: { kind: 'file', fileId: 'f1', fileName: 'msa.pdf', chunkId: 'c2', page: 9 }, quote: 'uncapped', verification: 'verified' },
];

describe('markdownBlocks', () => {
  it('flattens headings, paragraphs, lists and tables', () => {
    const b = markdownBlocks(MD);
    expect(b.map((x) => x.kind)).toEqual(['heading', 'paragraph', 'heading', 'list', 'table']);
    expect(b[4]).toMatchObject({ kind: 'table', header: ['Clause', 'Risk'], rows: [['Liability', 'High'], ['Term', 'Low']] });
  });
});

describe('generateXlsx', () => {
  it('writes a table sheet with numeric cells and a Sources sheet', () => {
    const buf = generateXlsx({
      title: 'Grid', table: { title: 'Review', columns: ['File', 'Fee'], rows: [['a.pdf', '1200'], ['b.pdf', null]] },
      markdown: 'See [[c:1]]', citations: CITES,
    });
    const wb = XLSX.read(buf, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['Review', 'Content', 'Sources']);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Review!, { header: 1 });
    expect(rows[0]).toEqual(['File', 'Fee']);
    expect(rows[1]).toEqual(['a.pdf', 1200]);
    const src = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Sources!, { header: 1 });
    expect(String(src[1]![1])).toContain('msa.pdf');
  });

  it('one sheet per markdown table, content sheet for text', () => {
    const wb = XLSX.read(generateXlsx({ title: 'T', markdown: MD }), { type: 'buffer' });
    expect(wb.SheetNames).toContain('Table 1');
    expect(wb.SheetNames).not.toContain('Sources');
  });
});

describe('generatePptx', () => {
  it('builds an outline with a slide per heading and a table slide', () => {
    const o = markdownToOutline('Deck', MD);
    expect(o.map((s) => s.title)).toEqual(['Findings', 'Risks', 'Risks']);
    expect(o[2]!.table?.header).toEqual(['Clause', 'Risk']);
    expect(o[0]!.bullets.length).toBeGreaterThan(1);
  });

  it('produces a valid .pptx (zip with slides)', async () => {
    const buf = await generatePptx({ title: 'Deck', markdown: MD, citations: CITES });
    const zip = await JSZip.loadAsync(buf);
    const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    // title + 3 content + sources
    expect(slides.length).toBe(5);
    const all = (await Promise.all(slides.map((s) => zip.file(s)!.async('string')))).join(' ');
    expect(all).toContain('Findings');
    expect(all).toContain('msa.pdf');
  });
});

describe('generatePdf', () => {
  it('produces a PDF with the text laid out over pages and survives unsupported characters', async () => {
    const long = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} ` + 'lorem ipsum dolor sit amet '.repeat(6)).join('\n\n');
    const buf = await generatePdf({ title: 'Report — “Q3” 日本語', markdown: `${MD}\n\n${long}`, citations: CITES });
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const doc = await PDFDocument.load(buf);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it('winAnsi maps punctuation and replaces what the standard fonts cannot draw', () => {
    expect(winAnsi('“a” – b…')).toBe('"a" - b...');
    expect(winAnsi('日')).toBe('?');
  });
});

describe('generateFile', () => {
  it('dispatches by format', async () => {
    expect((await generateFile('pdf', { title: 'x', markdown: 'hi' })).subarray(0, 4).toString()).toBe('%PDF');
    expect((await generateFile('xlsx', { title: 'x', markdown: 'hi' })).subarray(0, 2).toString()).toBe('PK');
  });
});
