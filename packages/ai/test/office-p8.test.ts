// Phase 8 — F: unit tests for in-place Office editing (formatting preserved), export formatting and Word templates.
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DOCX_FORMATTING, mergeDocxFormatting } from '@edura/shared';
import { markdownToDocx } from '../src/docx.js';
import { generatePptx } from '../src/files-p7.js';
import { mockOfficeEdits, validateOfficeChanges } from '../src/office-p8/edit.js';
import { applyOfficeChanges, cellXml, cloneParagraph, diffWords, extractOfficeUnits, redistribute, rewriteParagraph, setCell } from '../src/office-p8/ooxml.js';
import { applyDocxTemplate, inspectDocxTemplate } from '../src/office-p8/template.js';
import { withExportContext } from '../src/office-p8/prefs.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** A minimal .docx whose paragraphs are given as raw <w:p> XML. */
async function docx(paragraphs: string[], extra: Record<string, string> = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${paragraphs.join('')}<w:sectPr><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`);
  for (const [k, v] of Object.entries(extra)) zip.file(k, v);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const part = async (buf: Buffer, name = 'word/document.xml') => (await JSZip.loadAsync(buf)).file(name)!.async('string');

const BOLD_PARA = '<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t xml:space="preserve">The </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Supplier</w:t></w:r><w:r><w:t xml:space="preserve"> shall pay within 30 days.</w:t></w:r></w:p>';

describe('word-level diff and run redistribution', () => {
  it('keeps unchanged words in their runs and puts new words where the old ones were', () => {
    expect(redistribute(['The ', 'Supplier', ' shall pay within 30 days.'], 'The Supplier shall pay within 45 days.'))
      .toEqual(['The ', 'Supplier', ' shall pay within 45 days.']);
    expect(redistribute(['The ', 'Supplier', ' shall pay.'], 'The Customer shall pay.')).toEqual(['The ', 'Customer', ' shall pay.']);
    expect(redistribute(['A', 'B'], '')).toEqual(['', '']);
    expect(redistribute([], 'x')).toEqual([]);
  });
  it('produces a minimal diff', () => {
    const ops = diffWords('pay within 30 days', 'pay within 45 days');
    expect(ops.filter((o) => o.kind !== 'eq').map((o) => `${o.kind}:${o.text}`)).toEqual(['del:30', 'ins:45']);
  });
});

describe('paragraph rewriting', () => {
  it('rewrites run by run, keeping bold formatting and paragraph style', () => {
    const out = rewriteParagraph(BOLD_PARA, 'The Supplier shall pay within 45 days.');
    expect(out).toContain('<w:pStyle w:val="BodyText"/>');
    expect(out).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Supplier</w:t>');
    expect(out).toContain('shall pay within 45 days.');
  });
  it('adds a run to an empty paragraph, and clones a paragraph with its properties', () => {
    expect(rewriteParagraph('<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>', 'Hello & <you>')).toContain('<w:t xml:space="preserve">Hello &amp; &lt;you&gt;</w:t>');
    const clone = cloneParagraph(BOLD_PARA, 'New clause');
    expect(clone).toMatch(/^<w:p><w:pPr><w:pStyle w:val="BodyText"\/><\/w:pPr><w:r><w:t xml:space="preserve">New clause<\/w:t><\/w:r><\/w:p>$/);
  });
});

describe('Word files edited in place', () => {
  it('extracts paragraphs with addresses and applies replace, insert and delete', async () => {
    const buf = await docx([BOLD_PARA, '<w:p><w:r><w:t>Governing law: England.</w:t></w:r></w:p>', '<w:p><w:r><w:t>Remove me.</w:t></w:r></w:p>'], {
      'word/header1.xml': `<w:hdr ${W}><w:p><w:r><w:t>DRAFT</w:t></w:r></w:p></w:hdr>`,
    });
    const units = await extractOfficeUnits('docx', buf);
    expect(units.map((u) => u.target)).toEqual(['p:document:0', 'p:document:1', 'p:document:2', 'p:header1:0']);
    expect(units[3]!.location).toBe('Header 1, paragraph 1');
    const plan = mockOfficeEdits('Replace "30 days" with "45 days" and change "England" to "New York". Delete paragraphs containing "Remove me". Add "Notices are in writing." after "Governing law"', units, 'docx');
    const changes = validateOfficeChanges(plan.changes, units, 'docx');
    expect(changes.map((c) => `${c.target}:${c.op}`).sort()).toEqual(['p:document:0:replace', 'p:document:1:insert_after', 'p:document:1:replace', 'p:document:2:delete']);
    const out = await applyOfficeChanges('docx', buf, changes);
    expect(out.applied).toBe(4);
    const xml = await part(out.buffer);
    expect(xml).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Supplier</w:t>');
    expect(xml).toContain('within 45 days.');
    expect(xml).toContain('Governing law: New York.');
    expect(xml).toContain('Notices are in writing.');
    expect(xml).not.toContain('Remove me.');
    expect(xml).toContain('<w:pgMar w:top="1440"'); // section properties untouched
    expect(await part(out.buffer, 'word/header1.xml')).toContain('DRAFT');
    // the original buffer is not modified
    expect(await part(buf)).toContain('within 30 days');
  });

  it('refuses a change whose paragraph text changed since it was proposed, and empties table-cell paragraphs instead of removing them', async () => {
    const buf = await docx([`<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell text</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`, '<w:p><w:r><w:t>Body</w:t></w:r></w:p>']);
    const out = await applyOfficeChanges('docx', buf, [
      { target: 'p:document:0', op: 'delete', before: 'Cell text', after: '', reason: '' },
      { target: 'p:document:1', op: 'replace', before: 'Something else', after: 'X', reason: '' },
      { target: 'p:nope:1', op: 'replace', before: '', after: 'X', reason: '' },
    ]);
    expect(out.applied).toBe(1);
    expect(out.skipped.map((s) => s.target)).toEqual(expect.arrayContaining(['p:document:1', 'p:nope:1']));
    const xml = await part(out.buffer);
    expect(xml).toContain('<w:tc><w:p>'); // the cell keeps a paragraph
    expect(xml).not.toContain('Cell text');
  });

  it('drops invented targets and no-op replacements', async () => {
    const units = [{ target: 'p:document:0', text: 'Same', location: 'Paragraph 1' }];
    expect(validateOfficeChanges([
      { target: 'p:document:0', op: 'replace', after: 'Same' }, { target: 'p:document:9', op: 'replace', after: 'x' }, { target: 'p:document:0', op: 'bogus' },
    ], units, 'docx')).toEqual([]);
  });
});

describe('PowerPoint files edited in place', () => {
  it('rewrites slide paragraphs keeping run properties', async () => {
    const buf = await generatePptx({ title: 'Board update', markdown: '## Status\n\n- Revenue grew 10%\n- Hiring is on track' });
    const units = await extractOfficeUnits('pptx', buf);
    const target = units.find((u) => u.text.includes('Revenue grew'))!;
    expect(target.target).toMatch(/^s\d+:\d+$/);
    const out = await applyOfficeChanges('pptx', buf, [{ target: target.target, op: 'replace', before: target.text, after: 'Revenue grew 12%', reason: '' }]);
    expect(out.applied).toBe(1);
    const slide = await part(out.buffer, `ppt/slides/slide${/^s(\d+)/.exec(target.target)![1]}.xml`);
    expect(slide).toContain('Revenue grew 12%');
    expect(slide).not.toContain('Revenue grew 10%');
    expect(slide).toMatch(/<a:rPr[^>]*>[\s\S]*?<a:t>Revenue grew 12%<\/a:t>/);
  });
});

describe('Excel files edited in place', () => {
  async function workbook(): Promise<Buffer> {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item', 'Amount'], ['Fees', 100], ['Costs', 50]]), 'Q3 Totals');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    // give B2 a style index, as Excel would
    const zip = await JSZip.loadAsync(buf);
    const path = Object.keys(zip.files).find((n) => /^xl\/worksheets\/sheet1\.xml$/.test(n))!;
    zip.file(path, (await zip.file(path)!.async('string')).replace(/<c r="B2"/, '<c r="B2" s="1"'));
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  it('lists cells, sets values in place (keeping the style) and adds missing cells', async () => {
    const buf = await workbook();
    const units = await extractOfficeUnits('xlsx', buf);
    expect(units.map((u) => u.target)).toContain("'Q3 Totals'!B2");
    const plan = mockOfficeEdits("set 'Q3 Totals'!B2 to 175, set 'Q3 Totals'!C4 to =B2+B3", units, 'xlsx');
    const changes = validateOfficeChanges(plan.changes, units, 'xlsx');
    expect(changes).toHaveLength(2);
    const out = await applyOfficeChanges('xlsx', buf, changes);
    expect(out.applied).toBe(2);
    const zip = await JSZip.loadAsync(out.buffer);
    const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(sheet).toContain('<c r="B2" s="1"><v>175</v></c>');
    expect(sheet).toMatch(/<row r="4"[^>]*>[\s\S]*<c r="C4"><f>B2\+B3<\/f><\/c>/);
    expect(await zip.file('xl/workbook.xml')!.async('string')).toContain('fullCalcOnLoad="1"');
    const wb = XLSX.read(out.buffer, { type: 'buffer' });
    expect(wb.Sheets['Q3 Totals']!.B2!.v).toBe(175);
  });

  it('writes text as inline strings and inserts cells in column order', () => {
    expect(cellXml('A1', '3', 'Hello').xml).toBe('<c r="A1" s="3" t="inlineStr"><is><t xml:space="preserve">Hello</t></is></c>');
    const xml = '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="C1"><v>3</v></c></row></sheetData></worksheet>';
    expect(setCell(xml, 'B1', '2').xml).toContain('<c r="A1"><v>1</v></c><c r="B1"><v>2</v></c><c r="C1">');
    expect(setCell('<worksheet><sheetData/></worksheet>', 'A2', 'x').xml).toContain('<sheetData><row r="2">');
  });
});

describe('export formatting', () => {
  it('applies font, size, spacing, alignment, margins, page size and page numbers', async () => {
    const formatting = mergeDocxFormatting(DEFAULT_DOCX_FORMATTING, {
      font: 'Georgia', fontSize: 12, lineSpacing: 1.5, paragraphSpacing: 10, alignment: 'justify', margins: { left: 3 }, pageSize: 'letter', pageNumbers: true,
    });
    const buf = await markdownToDocx({ title: 'Memo', markdown: 'Body text.', citations: [], includeCitations: false, formatting });
    const zip = await JSZip.loadAsync(buf);
    const styles = await zip.file('word/styles.xml')!.async('string');
    expect(styles).toContain('w:ascii="Georgia"');
    expect(styles).toContain('<w:sz w:val="24"/>');
    expect(styles).toMatch(/<w:spacing[^>]*w:line="360"/);
    expect(styles).toContain('<w:jc w:val="both"/>');
    const doc = await zip.file('word/document.xml')!.async('string');
    expect(doc).toMatch(/<w:pgSz[^>]*w:w="12240"/);
    expect(doc).toMatch(/<w:pgMar[^>]*w:left="1701"/);
    expect(doc).toContain('w:after="200"');
    expect(doc).toContain('<w:footerReference');
  });

  it('keeps the built-in look without a request context and with null formatting', async () => {
    const a = await markdownToDocx({ title: 'T', markdown: 'x', citations: [], includeCitations: false });
    const b = await withExportContext({ workspaceId: '00000000-0000-0000-0000-000000000000', userId: '00000000-0000-0000-0000-000000000000' },
      () => markdownToDocx({ title: 'T', markdown: 'x', citations: [], includeCitations: false, formatting: null }));
    for (const buf of [a, b]) expect(await (await JSZip.loadAsync(buf)).file('word/styles.xml')!.async('string')).toContain('w:ascii="Calibri"');
  });
});

describe('Word templates', () => {
  async function template(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>');
    zip.file('word/document.xml', `<w:document ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rId7"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="2000" w:bottom="2000" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`);
    zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>');
    zip.file('word/header1.xml', `<w:hdr ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:p><w:r><w:t>ACME LLP — Privileged</w:t></w:r><w:r><w:drawing><a:blip xmlns:a="x" r:embed="rId1"/></w:drawing></w:r></w:p></w:hdr>`);
    zip.file('word/_rels/header1.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/></Relationships>');
    zip.file('word/media/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    zip.file('word/styles.xml', `<w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:rFonts w:ascii="Garamond"/><w:color w:val="7A1F1F"/></w:rPr><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style></w:styles>`);
    zip.file('word/numbering.xml', `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"/></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  it('describes what a template contributes', async () => {
    expect(await inspectDocxTemplate(await template())).toEqual({ styles: true, headers: 1, footers: 0, margins: true });
  });

  it('takes styles, numbering, headers (with images) and page setup from the template, keeping the generated body', async () => {
    const generated = await markdownToDocx({ title: 'Advice', markdown: '# Advice\n\n## Background\n\n- one\n- two\n\nText.', citations: [], includeCitations: false, formatting: null });
    const out = await applyDocxTemplate(generated, await template());
    const zip = await JSZip.loadAsync(out);
    const styles = await zip.file('word/styles.xml')!.async('string');
    expect(styles).toContain('w:color w:val="7A1F1F"'); // the template's Heading1
    expect(styles).toContain('<w:numId w:val="1001"/>'); // shifted to the merged numbering
    expect(styles).toContain('w:styleId="Title"'); // generated styles the template lacked
    const numbering = await zip.file('word/numbering.xml')!.async('string');
    expect(numbering).toContain('w:abstractNumId="1000"');
    expect(numbering).toContain('w:numId="1001"');
    expect(numbering.indexOf('w:abstractNumId="1000"')).toBeLessThan(numbering.indexOf('<w:num '));
    const doc = await zip.file('word/document.xml')!.async('string');
    expect(doc).toContain('Background');
    expect(doc).toContain('w:top="2000"');
    const ref = /<w:headerReference w:type="default" r:id="([^"]+)"\/>/.exec(doc)![1]!;
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    const target = new RegExp(`Id="${ref}"[^>]*Target="([^"]+)"`).exec(rels)![1]!;
    expect(await zip.file(`word/${target}`)!.async('string')).toContain('ACME LLP');
    const hdrRels = await zip.file(`word/_rels/${target}.rels`)!.async('string');
    const media = /Target="([^"]+)"/.exec(hdrRels)![1]!;
    expect(zip.file(`word/${media}`)).toBeTruthy();
    const ct = await zip.file('[Content_Types].xml')!.async('string');
    expect(ct).toContain(`PartName="/word/${target}"`);
    expect(ct).toMatch(/Extension="png"/);
  });
});
