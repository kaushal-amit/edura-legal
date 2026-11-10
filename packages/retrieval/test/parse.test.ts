import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { parseDocument, rowsToMarkdown } from '../src/parse.js';

async function makeDocx(paragraphs: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>');
  zip.file('_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>');
  zip.file('word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('') +
    '</w:body></w:document>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function makePptx(slides: string[][]): Promise<Buffer> {
  const zip = new JSZip();
  slides.forEach((paras, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`,
      '<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree>' +
      paras.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('') +
      '</p:spTree></p:cSld></p:sld>');
  });
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Builds a tiny valid PDF with one text line per page. */
function makePdf(pageTexts: string[]): Buffer {
  const objs: string[] = [];
  const n = pageTexts.length;
  // 1 catalog, 2 pages, 3 font, then (page, content) pairs
  const kids = pageTexts.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pageTexts.forEach((t, i) => {
    const stream = `BT /F1 12 Tf 72 720 Td (${t}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('parseDocument', () => {
  it('txt / md: decodes utf8, strips BOM, normalizes newlines', async () => {
    const r = await parseDocument(Buffer.from('﻿Hello\r\nWorld — ünïcode\r\n'), 'txt');
    expect(r.text).toBe('Hello\nWorld — ünïcode');
    expect(r.pages).toEqual([]);
    expect((await parseDocument(Buffer.from('# Title\n\nBody'), 'md')).text).toBe('# Title\n\nBody');
  });

  it('csv: converts to a markdown table', async () => {
    const r = await parseDocument(Buffer.from('Party,Role,Amount\nAcme Corp,Supplier,"1,000"\nBeta LLC,Customer,250\n'), 'csv');
    expect(r.text).toContain('| Party | Role | Amount |');
    expect(r.text).toContain('| Acme Corp | Supplier | 1,000 |');
    expect(r.text.split('\n')).toHaveLength(4);
  });

  it('xlsx: one markdown table per sheet', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Contract', 'Term'], ['MSA', '3 years']]), 'Contracts');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name'], ['A|B']]), 'People');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const r = await parseDocument(buf, 'xlsx');
    expect(r.text).toContain('## Sheet: Contracts');
    expect(r.text).toContain('| MSA | 3 years |');
    expect(r.text).toContain('## Sheet: People');
    expect(r.text).toContain('A\\|B');
    expect(r.metadata.sheets).toEqual(['Contracts', 'People']);
  });

  it('docx: extracts paragraphs', async () => {
    const buf = await makeDocx(['1. Definitions', 'Affiliate means any entity that controls a party.', '12.3 Change of Control']);
    const r = await parseDocument(buf, 'docx');
    expect(r.text).toContain('1. Definitions');
    expect(r.text).toContain('Affiliate means any entity that controls a party.');
    expect(r.text).toContain('12.3 Change of Control');
  });

  it('pptx: slides become pages with consistent offsets', async () => {
    const buf = await makePptx([['Deal overview', 'Target: Acme'], ['Key risks', 'Change of control']]);
    const r = await parseDocument(buf, 'pptx');
    expect(r.pages).toHaveLength(2);
    for (const p of r.pages) expect(r.text.slice(p.charStart, p.charEnd)).toMatch(new RegExp(`^Slide ${p.page}\\n`));
    expect(r.text.slice(r.pages[1].charStart, r.pages[1].charEnd)).toContain('Change of control');
  });

  it('pdf: page-aware text with offsets matching the final text', async () => {
    const buf = makePdf(['First page about indemnification.', 'Second page about termination.']);
    const r = await parseDocument(buf, 'pdf');
    expect(r.pages).toHaveLength(2);
    expect(r.metadata.pageCount).toBe(2);
    expect(r.text.slice(r.pages[0].charStart, r.pages[0].charEnd)).toContain('indemnification');
    expect(r.text.slice(r.pages[1].charStart, r.pages[1].charEnd)).toContain('termination');
    expect(r.pages[1].charEnd).toBe(r.text.length);
  });

  it('html / json / xml / rtf', async () => {
    const html = await parseDocument(Buffer.from('<html><head><title>T</title></head><body><h1>Notice</h1><p>Hello <b>world</b></p><script>x()</script></body></html>'), 'html');
    expect(html.text).toContain('Notice');
    expect(html.text).toContain('Hello world');
    expect(html.metadata.title).toBe('T');
    const json = await parseDocument(Buffer.from('{"a":{"b":1}}'), 'json');
    expect(json.text).toBe('{\n  "a": {\n    "b": 1\n  }\n}');
    const xml = await parseDocument(Buffer.from('<?xml version="1.0"?><doc><title>Act &amp; Rules</title><p>Clause one</p></doc>'), 'xml');
    expect(xml.text).toContain('Act & Rules');
    expect(xml.text).toContain('Clause one');
    const rtf = await parseDocument(Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Hello \\b bold\\b0  text\\par Second line}'), 'rtf');
    expect(rtf.text).toContain('Hello bold text');
    expect(rtf.text).toContain('Second line');
  });

  it('eml: headers + body', async () => {
    const eml = 'From: Alice <alice@example.com>\r\nTo: Bob <bob@example.com>\r\nSubject: Draft NDA\r\nDate: Mon, 3 Nov 2025 10:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nPlease review the attached NDA.\r\n';
    const r = await parseDocument(Buffer.from(eml), 'eml');
    expect(r.text).toContain('Subject: Draft NDA');
    expect(r.text).toContain('From: Alice <alice@example.com>');
    expect(r.text).toContain('Please review the attached NDA.');
    expect(r.metadata.subject).toBe('Draft NDA');
  });

  it('rejects unsupported types', async () => {
    await expect(parseDocument(Buffer.from('x'), 'exe')).rejects.toThrow(/Unsupported/);
  });
});

describe('rowsToMarkdown', () => {
  it('pads ragged rows and skips empty ones', () => {
    expect(rowsToMarkdown([['a', 'b'], [], ['1']])).toBe('| a | b |\n| --- | --- |\n| 1 |  |');
  });
});
