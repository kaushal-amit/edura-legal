import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { parseDocument } from '../src/parse.js';
import { chunkText } from '../src/chunk.js';

async function docx(documentXml: string, commentsXml?: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${documentXml}</w:body></w:document>`);
  if (commentsXml) zip.file('word/comments.xml', `<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${commentsXml}</w:comments>`);
  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
}

describe('Phase 7 F2: Excel formulas and cell references', () => {
  function workbook(): Buffer {
    const wb = XLSX.utils.book_new();
    const ws: XLSX.WorkSheet = {
      A1: { t: 's', v: 'Item' }, B1: { t: 's', v: 'Fee' },
      A2: { t: 's', v: 'Setup' }, B2: { t: 'n', v: 100 },
      A3: { t: 's', v: 'Support' }, B3: { t: 'n', v: 250 },
      A4: { t: 's', v: 'Total' }, B4: { t: 'n', v: 350, f: 'SUM(B2:B3)' },
      '!ref': 'A1:B4',
    };
    XLSX.utils.book_append_sheet(wb, ws, 'Fees');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name'], ['Ann']]), 'Q3 Totals');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  it('keeps formulas with their computed values and addresses every row', async () => {
    const r = await parseDocument(workbook(), 'xlsx');
    expect(r.text).toContain('## Sheet: Fees');
    expect(r.text).toContain('| Fees!A2:B2 | Setup | 100 |');
    expect(r.text).toContain('Fees!B4: =SUM(B2:B3) -> 350');
    expect(r.metadata).toMatchObject({ cellRefs: true, formulaCount: 1, sheets: ['Fees', 'Q3 Totals'] });
  });

  it('quotes sheet names that need it', async () => {
    const r = await parseDocument(workbook(), 'xlsx');
    expect(r.text).toContain("'Q3 Totals'!A2:A2");
  });

  it('chunks keep the sheet-and-cell address inside their text', async () => {
    const r = await parseDocument(workbook(), 'xlsx');
    const chunks = chunkText(r.text, r.pages);
    expect(chunks.some((c) => c.text.includes('Fees!B4'))).toBe(true);
  });

  it('csv is unchanged', async () => {
    const r = await parseDocument(Buffer.from('a,b\n1,2\n'), 'csv');
    expect(r.text).toContain('| 1 | 2 |');
    expect(r.metadata.cellRefs).toBeUndefined();
  });
});

describe('Phase 7 F3: Word tracked changes and comments', () => {
  const W = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;

  it('annotates insertions, deletions and comments', async () => {
    const body =
      `<w:p>${W('The fee is ')}<w:del w:id="1" w:author="Ann"><w:r><w:delText>USD 5,000</w:delText></w:r></w:del>` +
      `<w:ins w:id="2" w:author="Bob">${W('USD 7,500')}</w:ins>${W(' per month.')}</w:p>` +
      `<w:p><w:commentRangeStart w:id="0"/>${W('Term: one year')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`;
    const comments = '<w:comment w:id="0" w:author="Cy"><w:p><w:r><w:t>Check renewal &amp; notice period</w:t></w:r></w:p></w:comment>';
    const r = await parseDocument(await docx(body, comments), 'docx');
    expect(r.text).toContain('The fee is [-USD 5,000-][+USD 7,500+] per month.');
    expect(r.text).toContain('Term: one year [Comment (Cy): Check renewal & notice period]');
    expect(r.metadata).toMatchObject({ annotated: true, trackedChanges: { insertions: 1, deletions: 1 }, commentCount: 1 });
  });

  it('a document without revisions takes the plain path', async () => {
    const r = await parseDocument(await docx(`<w:p>${W('Plain text only.')}</w:p>`), 'docx');
    expect(r.text).toContain('Plain text only.');
    expect(r.metadata.annotated).toBeUndefined();
  });

  it('ignores paragraph-mark revisions without text', async () => {
    const body = `<w:p><w:pPr><w:rPr><w:ins w:id="3" w:author="Z"/></w:rPr></w:pPr>${W('Hello')}</w:p>`;
    const r = await parseDocument(await docx(body), 'docx');
    expect(r.text).toBe('Hello');
  });
});
