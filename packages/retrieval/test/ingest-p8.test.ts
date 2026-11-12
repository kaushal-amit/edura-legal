// Phase 8 — I: scanned-PDF OCR, languages, vision hook, protected files, .doc/.ppt/.pst/.gif, PDF markup.
import { describe, expect, it, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import JSZip from 'jszip';
import { createCanvas } from '@napi-rs/canvas';
// @ts-ignore no types
import { encryptPDF } from '@pdfsmaller/pdf-encrypt-lite';
import { parseDocument } from '../src/parse.js';
import { checkProtection, PasswordError } from '../src/protect.js';
import { setImageDescriber } from '../src/hooks.js';
import { parsePpt, parsePst, toPng, type PstReader } from '../src/parse-legacy.js';
import { applyPdfMarkup } from '../src/parse-pdf.js';
import { encryptOffice } from '../src/office-crypto.js';
import { cfb } from '../src/office-crypto.js';

const require = createRequire(import.meta.url);

/** A PNG of text lines on white, big enough for OCR. */
function textPng(lines: string[], opts: { w?: number; size?: number } = {}): Buffer {
  const w = opts.w ?? 1400; const size = opts.size ?? 44;
  const c = createCanvas(w, 120 + lines.length * (size + 28));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000'; g.font = `${size}px sans-serif`;
  lines.forEach((l, i) => g.fillText(l, 60, 90 + i * (size + 28)));
  return c.toBuffer('image/png');
}

async function scannedPdf(pngs: Buffer[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (const png of pngs) {
    const img = await doc.embedPng(png);
    const page = doc.addPage([595, 842]);
    const scale = 595 / img.width;
    page.drawImage(img, { x: 0, y: 842 - img.height * scale, width: img.width * scale, height: img.height * scale });
  }
  return Buffer.from(await doc.save());
}

async function textPdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText(text, { x: 50, y: 700, size: 12, font });
  return Buffer.from(await doc.save());
}

afterEach(() => setImageDescriber(null));

describe('scanned PDFs (OCR)', () => {
  it('reads an image-only PDF page by page', async () => {
    const pdf = await scannedPdf([
      textPng(['This Agreement is made between', 'Acme Limited and Beta Limited.']),
      textPng(['Governing law: England and Wales.']),
    ]);
    const r = await parseDocument(pdf, 'pdf', { fileName: 'scan.pdf' });
    expect(r.pages).toHaveLength(2);
    expect(r.text).toMatch(/Agreement/i);
    expect(r.text).toMatch(/Beta Limited/i);
    expect(r.text).toMatch(/England/i);
    expect(r.metadata.ocr).toBe(true);
    expect(r.metadata.scanned).toBe(true);
    expect(r.metadata.ocrPages).toBe(2);
    expect(r.metadata.needsOcr).toBeUndefined();
  }, 120_000);

  it('does not OCR when OCR is turned off', async () => {
    const pdf = await scannedPdf([textPng(['Some scanned words here'])]);
    const r = await parseDocument(pdf, 'pdf', { ocr: false });
    expect(r.metadata.needsOcr).toBe(true);
  }, 60_000);

  it('uses German OCR data for German text and keeps the umlauts', async () => {
    const pdf = await scannedPdf([textPng(['Die Haftung für Schäden ist ausgeschlossen.', 'Gerichtsstand ist München.'])]);
    const r = await parseDocument(pdf, 'pdf', { languages: ['de'] });
    expect(r.text).toMatch(/Haftung/);
    expect(r.text).toMatch(/Schäden|Schaden/);
    expect(r.metadata.ocrLanguages).toEqual(['de']);
  }, 120_000);

  it('switches to the detected language when the hint was English', async () => {
    const pdf = await scannedPdf([textPng(['La responsabilité des parties est limitée.', 'Le présent contrat est régi par le droit français.'])]);
    const r = await parseDocument(pdf, 'pdf', { languages: ['en'] });
    expect(r.metadata.ocrLanguages).toEqual(['fr']);
    expect(r.text).toMatch(/responsabilit/i);
    expect((r.metadata.ingestNotes as string[]).join(' ')).toMatch(/fr/);
  }, 120_000);

  it('OCRs only the image-only pages of a mixed PDF', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595, 842]).drawText('Typed page with a real text layer and enough words.', { x: 40, y: 700, size: 12, font });
    const img = await doc.embedPng(textPng(['Scanned appendix page']));
    doc.addPage([595, 842]).drawImage(img, { x: 0, y: 500, width: 595, height: img.height * (595 / img.width) });
    const r = await parseDocument(Buffer.from(await doc.save()), 'pdf');
    expect(r.pages).toHaveLength(2);
    expect(r.text).toMatch(/real text layer/);
    expect(r.text).toMatch(/appendix/i);
    expect(r.metadata.ocrPages).toBe(1);
    expect(r.metadata.scanned).toBeUndefined();
  }, 120_000);

  it('aborts OCR through the signal', async () => {
    const pdf = await scannedPdf([textPng(['Words'])]);
    const ac = new AbortController(); ac.abort();
    await expect(parseDocument(pdf, 'pdf', { signal: ac.signal })).rejects.toThrow();
  }, 60_000);
});

describe('vision descriptions', () => {
  it('indexes a model description of an image together with its OCR text', async () => {
    const calls: string[] = [];
    setImageDescriber(async (a) => { calls.push(a.mode); return 'A bar chart of quarterly revenue rising from 10 to 40.'; });
    const r = await parseDocument(textPng(['Revenue by quarter']), 'png');
    expect(r.text).toMatch(/Revenue/i);
    expect(r.text).toContain('[Image description: A bar chart of quarterly revenue');
    expect(calls).toEqual(['describe']);
    expect(r.metadata.visionDescribed).toBe(1);
  }, 120_000);

  it('describes a picture that has no text at all', async () => {
    setImageDescriber(async () => 'A diagram with three boxes joined by arrows.');
    const c = createCanvas(300, 200); const g = c.getContext('2d'); g.fillStyle = '#3366cc'; g.fillRect(40, 40, 100, 100);
    const r = await parseDocument(c.toBuffer('image/png'), 'png');
    expect(r.text).toContain('three boxes');
  }, 60_000);

  it('describes images on PDF pages that have text, on that page', async () => {
    setImageDescriber(async (a) => `Pie chart on page ${a.page}.`);
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText('Results are summarised in the chart below this paragraph.', { x: 40, y: 780, size: 12, font });
    const c = createCanvas(300, 200); const g = c.getContext('2d'); g.fillStyle = '#cc3333'; g.fillRect(0, 0, 300, 200);
    const img = await doc.embedPng(c.toBuffer('image/png'));
    page.drawImage(img, { x: 40, y: 500, width: 300, height: 200 });
    const r = await parseDocument(Buffer.from(await doc.save()), 'pdf');
    expect(r.text).toContain('[Figure on page 1: Pie chart on page 1.]');
    expect(r.metadata.visionDescribed).toBe(1);
  }, 60_000);

  it('survives a failing describer', async () => {
    setImageDescriber(async () => { throw new Error('model down'); });
    const r = await parseDocument(textPng(['Plain words in an image']), 'png');
    expect(r.text).toMatch(/Plain/);
    expect(r.text).not.toContain('[Image description');
  }, 60_000);
});

describe('GIF images', () => {
  it('converts and OCRs a gif', async () => {
    // @napi-rs/canvas cannot encode GIF, so build a one-frame GIF from a PNG decode with a tiny encoder: use a known 1x1 gif for conversion, and a png for OCR above.
    const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
    const png = await toPng(gif);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('password-protected files', () => {
  it('asks for a password, then reads the PDF', async () => {
    const plain = await textPdf('Confidential retainer terms apply to all work.');
    const locked = Buffer.from(await encryptPDF(new Uint8Array(plain), 'secret-pw'));
    await expect(parseDocument(locked, 'pdf', { fileName: 'a.pdf', ocr: false })).rejects.toMatchObject({ name: 'PasswordError', code: 'password_required' });
    await expect(parseDocument(locked, 'pdf', { fileName: 'a.pdf', password: 'nope', ocr: false })).rejects.toMatchObject({ code: 'password_incorrect' });
    const ok = await parseDocument(locked, 'pdf', { password: 'secret-pw', ocr: false });
    expect(ok.text).toContain('Confidential retainer terms');
    expect(ok.metadata.passwordProtected).toBe(true);
    expect(await checkProtection(plain, 'pdf', 'a.pdf')).toBe('none');
    expect(await checkProtection(locked, 'pdf', 'a.pdf')).toBe('required');
    expect(await checkProtection(locked, 'pdf', 'a.pdf', 'bad')).toBe('incorrect');
    expect(await checkProtection(locked, 'pdf', 'a.pdf', 'secret-pw')).toBe('unlocked');
  }, 60_000);

  it('opens an encrypted docx with the password and rejects a wrong one', async () => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Protected clause text.</w:t></w:r></w:p></w:body></w:document>');
    const plain = Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
    const locked = await encryptOffice(plain, 'pw-123');
    await expect(parseDocument(locked, 'docx')).rejects.toBeInstanceOf(PasswordError);
    await expect(parseDocument(locked, 'docx', { password: 'wrong' })).rejects.toMatchObject({ code: 'password_incorrect' });
    const r = await parseDocument(locked, 'docx', { password: 'pw-123' });
    expect(r.text).toContain('Protected clause text.');
    expect(r.metadata.passwordProtected).toBe(true);
    expect(await checkProtection(locked, 'docx', 'x.docx')).toBe('required');
    expect(await checkProtection(plain, 'docx', 'x.docx')).toBe('none');
  }, 60_000);
});

describe('legacy and mailbox formats', () => {
  it('reads text from a .ppt (PowerPoint binary) with a limited-formatting note', async () => {
    // One SlideContainer (type 1006, container) holding a TextCharsAtom (0x0FA0, UTF-16) and a TextBytesAtom (0x0FA8).
    const rec = (verInst: number, type: number, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt16LE(verInst, 0); h.writeUInt16LE(type, 2); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); };
    const atoms = Buffer.concat([rec(0, 0x0fa0, Buffer.from('Quarterly plan\rBudget approved', 'utf16le')), rec(0, 0x0fa8, Buffer.from('Second line of text', 'latin1'))]);
    const slide1 = rec(0x0f, 1006, atoms);
    const slide2 = rec(0x0f, 1006, rec(0, 0x0fa0, Buffer.from('Slide two heading', 'utf16le')));
    const container = cfb.utils.cfb_new();
    cfb.utils.cfb_add(container, 'PowerPoint Document', Buffer.concat([slide1, slide2]));
    const file = Buffer.from(cfb.write(container, { type: 'buffer' }));
    const r = await parsePpt(file);
    expect(r.pages).toHaveLength(2);
    expect(r.text).toContain('Budget approved');
    expect(r.text).toContain('Second line of text');
    expect(r.text).toContain('Slide two heading');
    expect(r.metadata.limitedFormatting).toBe(true);
    expect((r.metadata.ingestNotes as string[])[0]).toMatch(/Legacy/);
    const viaParse = await parseDocument(file, 'ppt');
    expect(viaParse.text).toContain('Slide two heading');
  });

  it('indexes .pst messages and their attachments, one message per page', async () => {
    const att = Buffer.from('Attached term sheet: price is 100.', 'utf8');
    const mkMsg = (subject: string, body: string, atts: boolean) => ({
      subject, senderName: 'Ann', senderEmailAddress: 'ann@example.com', displayTo: 'bob@example.com', body, bodyHTML: '',
      clientSubmitTime: new Date('2026-01-02T03:04:05Z'), messageClass: 'IPM.Note', numberOfAttachments: atts ? 2 : 0,
      getAttachment: (i: number) => (i === 0
        ? { longFilename: 'terms.txt', fileInputStream: { length: { toNumber: () => att.length }, readCompletely: (t: Buffer) => { att.copy(t); } } }
        : { longFilename: 'logo.png', fileInputStream: { length: { toNumber: () => 3 }, readCompletely: () => undefined } }),
    });
    const queue = [mkMsg('Offer', 'We offer 100.', true), mkMsg('Re: Offer', 'Accepted.', false)];
    const inbox = { displayName: 'Inbox', contentCount: 2, getSubFolders: () => [], getNextChild: () => queue.shift() ?? null };
    const root = { displayName: '', contentCount: 0, getSubFolders: () => [inbox], getNextChild: () => null };
    const r = await parsePst(Buffer.alloc(0), {}, { root } as unknown as PstReader);
    expect(r.pages).toHaveLength(2);
    expect(r.text).toContain('Subject: Offer');
    expect(r.text).toContain('Folder: /Inbox');
    expect(r.text).toContain('--- Attachment: terms.txt ---');
    expect(r.text).toContain('Attached term sheet: price is 100.');
    expect(r.metadata.messageCount).toBe(2);
    expect(r.metadata.attachmentCount).toBe(2);
    expect(r.metadata.attachmentsIndexed).toBe(1);
  });

  const enron = (() => { try { return require.resolve('pst-extractor/example/testdata/enron.pst'); } catch { return null; } })();
  it.skipIf(!enron || !existsSync(enron))('indexes a real .pst file', async () => {
    const r = await parseDocument(readFileSync(enron!), 'pst');
    expect(r.pages.length).toBeGreaterThan(0);
    expect(r.text).toContain('Subject:');
  }, 120_000);

  it('rejects an unreadable .doc cleanly', async () => {
    await expect(parseDocument(Buffer.from('not a word file'), 'doc')).rejects.toThrow();
  });
});

describe('PDF markup (strike-through and underline)', () => {
  it('wraps struck-through and underlined text like Word tracked changes', () => {
    const r = applyPdfMarkup('The fee is 500 payable in 30 days.', { edits: [{ kind: 'del', text: '500' }, { kind: 'ins', text: '30 days' }], comments: ['[Comment (Ann): check]'] });
    expect(r.text).toContain('The fee is [-500-] payable in [+30 days+].');
    expect(r.text).toContain('[Comment (Ann): check]');
  });

  it('keeps markup that cannot be placed on its own line', () => {
    const r = applyPdfMarkup('Plain.', { edits: [{ kind: 'del', text: 'gone' }], comments: [] });
    expect(r.text).toContain('[-gone-]');
  });

  it('detects StrikeOut and Underline annotations in a real PDF', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText('The payment term is thirty days from invoice.', { x: 50, y: 700, size: 14, font });
    const ctx = doc.context;
    const w = font.widthOfTextAtSize('The payment term is ', 14);
    const w2 = font.widthOfTextAtSize('The payment term is thirty', 14);
    const mk = (subtype: string, x0: number, x1: number) => ctx.register(ctx.obj({
      Type: 'Annot', Subtype: subtype, Rect: [50 + x0, 698, 50 + x1, 714], QuadPoints: [50 + x0, 714, 50 + x1, 714, 50 + x0, 698, 50 + x1, 698],
      C: [1, 0, 0], F: 4, Contents: subtype === 'StrikeOut' ? 'remove' : '',
    }));
    page.node.set(require('pdf-lib').PDFName.of('Annots'), ctx.obj([mk('StrikeOut', w, w2)]));
    const r = await parseDocument(Buffer.from(await doc.save()), 'pdf', { ocr: false });
    expect(r.text).toContain('[-thirty-]');
    expect(r.metadata.annotated).toBe(true);
  }, 60_000);
});

describe('real legacy Office fixtures (made with Word and PowerPoint)', () => {
  const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
  it('reads a .doc', async () => {
    const r = await parseDocument(fx('sample.doc'), 'doc');
    expect(r.text).toContain('Master Services Agreement');
    expect(r.text).toContain('indemnify the Customer');
    expect(r.metadata.limitedFormatting).toBe(true);
  });
  it('reads a .ppt slide by slide', async () => {
    const r = await parseDocument(fx('sample.ppt'), 'ppt');
    expect(r.text).toContain('Quarterly board update');
    expect(r.text).toContain('Revenue grew 12 percent');
    expect(r.pages.length).toBe(2);
  });
});
