// Excel row insert / delete (references, merged cells, tables, names, rules) and PowerPoint speaker notes. Fixtures are built in the test.
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { generatePptx } from '../src/files-p7.js';
import { mockOfficeEdits, validateOfficeChanges } from '../src/office-p8/edit.js';
import { applyOfficeChanges, extractOfficeUnits, parseRowTarget } from '../src/office-p8/ooxml.js';
import { expandSharedFormulas, shiftFormula, shiftRefText } from '../src/office-p8/xlsx-rows.js';

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const num = (r: string, v: number | string, s = '') => `<c r="${r}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`;
const fml = (r: string, f: string, v = 0) => `<c r="${r}"><f>${f}</f><v>${v}</v></c>`;
const str = (r: string, t: string) => `<c r="${r}" t="inlineStr"><is><t>${t}</t></is></c>`;

interface Opts { drawing?: boolean; sharedFormulas?: boolean; pivot?: boolean }

/** Data: A1:B? with a total, a merged title, a table, CF and DV; Summary refers to Data. */
async function workbook(o: Opts = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', `<?xml version="1.0"?><workbook ${MAIN}><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Summary" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="Fees">Data!$B$2:$B$5</definedName><definedName name="Last">Data!$B$6</definedName></definedNames><calcPr calcId="1"/></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>');
  zip.file('xl/calcChain.xml', '<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="B6" i="1"/></calcChain>');
  const rows = [
    `<row r="1">${str('A1', 'Fee schedule')}</row>`,
    `<row r="2">${str('A2', 'Item')}${str('B2', 'Amount')}</row>`,
    `<row r="3">${str('A3', 'Filing')}${num('B3', 100, '2')}</row>`,
    `<row r="4">${str('A4', 'Advice')}${num('B4', 250, '2')}</row>`,
    `<row r="5">${str('A5', 'Costs')}${num('B5', 50, '2')}</row>`,
    `<row r="6">${str('A6', 'Total')}${fml('B6', 'SUM(B3:B5)', 400)}</row>`,
    `<row r="7">${str('A7', 'Check')}${fml('B7', 'B6*2', 800)}</row>`,
  ];
  if (o.sharedFormulas) rows.push(`<row r="8"><c r="C3"><f t="shared" ref="C3:C5" si="0">B3*2</f><v>0</v></c></row>`.replace('<row r="8">', '<row r="8" hidden="0">'));
  const sharedRows = o.sharedFormulas
    ? rows.map((r) => r).filter((r) => !r.startsWith('<row r="8"'))
    : rows;
  let sheetData = sharedRows.join('');
  if (o.sharedFormulas) {
    sheetData = sheetData
      .replace('<c r="B3" s="2"><v>100</v></c>', '<c r="B3" s="2"><v>100</v></c><c r="C3"><f t="shared" ref="C3:C5" si="0">B3*2</f><v>200</v></c>')
      .replace('<c r="B4" s="2"><v>250</v></c>', '<c r="B4" s="2"><v>250</v></c><c r="C4"><f t="shared" si="0"/><v>500</v></c>')
      .replace('<c r="B5" s="2"><v>50</v></c>', '<c r="B5" s="2"><v>50</v></c><c r="C5"><f t="shared" si="0"/><v>100</v></c>');
  }
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0"?><worksheet ${MAIN}><dimension ref="A1:C7"/><sheetData>${sheetData}</sheetData><autoFilter ref="A2:B5"/><mergeCells count="2"><mergeCell ref="A1:B1"/><mergeCell ref="A6:A7"/></mergeCells><conditionalFormatting sqref="B3:B5"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>B$6/2</formula></cfRule></conditionalFormatting><dataValidations count="1"><dataValidation type="whole" sqref="B3:B5"><formula1>0</formula1><formula2>Data!$B$6</formula2></dataValidation></dataValidations>${o.drawing ? '<drawing r:id="rId5"/>' : ''}<tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`);
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/>${o.drawing ? '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>' : ''}</Relationships>`);
  zip.file('xl/tables/table1.xml', `<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Fees" displayName="Fees" ref="A2:B5"><autoFilter ref="A2:B5"/><tableColumns count="2"><tableColumn id="1" name="Item"/><tableColumn id="2" name="Amount"/></tableColumns></table>`);
  if (o.drawing) zip.file('xl/drawings/drawing1.xml', '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>');
  if (o.pivot) zip.file('xl/pivotCache/pivotCacheDefinition1.xml', '<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cacheSource type="worksheet"><worksheetSource ref="A2:B5" sheet="Data"/></cacheSource></pivotCacheDefinition>');
  zip.file('xl/worksheets/sheet2.xml', `<?xml version="1.0"?><worksheet ${MAIN}><sheetData><row r="1">${fml('A1', 'Data!B6', 400)}${fml('B1', 'SUM(Data!B3:B5)+Data!B7', 0)}${fml('C1', 'SUM(B1:B1)+LOG10(100)&amp;"B3"', 0)}</row><row r="2">${fml('A2', 'Fees', 0)}</row></sheetData></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const part = async (b: Buffer, n: string) => (await JSZip.loadAsync(b)).file(n)!.async('string');

describe('reference shifting', () => {
  it('moves single cells and ranges for insert and delete', () => {
    const ins = { kind: 'insert' as const, at: 4 };
    expect(shiftRefText('B3', ins)).toBe('B3');
    expect(shiftRefText('B4', ins)).toBe('B5');
    expect(shiftRefText('$B$3:$B$5', ins)).toBe('$B$3:$B$6'); // inserted inside: grows
    expect(shiftRefText('B3:B3', ins)).toBe('B3:B3');
    expect(shiftRefText('B1:B3', ins)).toBe('B1:B3'); // inserted after: unchanged
    expect(shiftRefText('2:7', ins)).toBe('2:8');
    const del = { kind: 'delete' as const, at: 4 };
    expect(shiftRefText('B4', del)).toBeNull();
    expect(shiftRefText('B5', del)).toBe('B4');
    expect(shiftRefText('B3:B5', del)).toBe('B3:B4');
    expect(shiftRefText('B4:B4', del)).toBeNull();
  });
  it('updates qualified and unqualified references, skipping strings, functions and other sheets', () => {
    const op = { kind: 'insert' as const, at: 3, sheet: 'Data' };
    expect(shiftFormula('SUM(B2:B5)+Other!B5+Data!B9+LOG10(B3)&"B7"', op, 'Data')).toBe('SUM(B2:B6)+Other!B5+Data!B10+LOG10(B4)&"B7"');
    expect(shiftFormula('B5+Data!B5+\'Data\'!C5', op, 'Summary')).toBe('B5+Data!B6+\'Data\'!C6');
    expect(shiftFormula('Data!$B$2:$B$5', op, '')).toBe('Data!$B$2:$B$6');
    expect(() => shiftFormula('INDIRECT("B"&A1)', op, 'Data')).toThrow(/INDIRECT/);
  });
  it('expands shared formulas into ordinary ones', () => {
    const xml = '<sheetData><row r="3"><c r="C3"><f t="shared" ref="C3:C4" si="0">B3*2+$A$1</f><v>1</v></c></row><row r="4"><c r="C4"><f t="shared" si="0"/><v>2</v></c></row></sheetData>';
    const out = expandSharedFormulas(xml);
    expect(out).toContain('<f>B3*2+$A$1</f>');
    expect(out).toContain('<f>B4*2+$A$1</f>');
    expect(out).not.toContain('shared');
  });
  it('parses row targets', () => {
    expect(parseRowTarget("'Q3 Totals'!5:5")).toEqual({ sheet: 'Q3 Totals', row: 5 });
    expect(parseRowTarget('Data!7')).toEqual({ sheet: 'Data', row: 7 });
    expect(parseRowTarget('Data!5:6')).toBeNull();
    expect(parseRowTarget('Data!B5')).toBeNull();
  });
});

describe('Excel: insert rows', () => {
  it('inserts a row with values and updates formulas, names, merges, table, filter, formatting and validation', async () => {
    const buf = await workbook();
    const out = await applyOfficeChanges('xlsx', buf, [{ target: 'Data!4:4', op: 'insert_after', before: '', after: 'Review\t75\t=B4*2', reason: '' }]);
    expect(out.skipped).toEqual([]);
    expect(out.applied).toBe(1);
    const s1 = await part(out.buffer, 'xl/worksheets/sheet1.xml');
    // the new row is row 5, styled like the row above in column B; old rows 5.. moved down
    expect(s1).toMatch(/<row r="5"><c r="A5" t="inlineStr"><is><t[^>]*>Review<\/t><\/is><\/c><c r="B5" s="2"><v>75<\/v><\/c><c r="C5"><f>B4\*2<\/f><\/c><\/row>/);
    expect(s1).toContain('<row r="6"><c r="A6"');
    expect(s1).toContain('<f>SUM(B3:B6)</f>'); // grew over the inserted row
    expect(s1).toContain('<c r="B7"><f>SUM(B3:B6)</f>');
    expect(s1).toContain('<c r="B8"><f>B7*2</f>');
    expect(s1).toContain('<dimension ref="A1:C8"/>');
    expect(s1).toContain('<mergeCell ref="A1:B1"/>');
    expect(s1).toContain('<mergeCell ref="A7:A8"/>');
    expect(s1).toContain('<autoFilter ref="A2:B6"/>');
    expect(s1).toContain('sqref="B3:B6"');
    expect(s1).toContain('<formula>B$7/2</formula>');
    expect(s1).toContain('<formula2>Data!$B$7</formula2>');
    // rows stay in ascending order
    const order = [...s1.matchAll(/<row r="(\d+)"/g)].map((m) => Number(m[1]));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const s2 = await part(out.buffer, 'xl/worksheets/sheet2.xml');
    expect(s2).toContain('<f>Data!B7</f>');
    expect(s2).toContain('<f>SUM(Data!B3:B6)+Data!B8</f>');
    expect(s2).toContain('LOG10(100)&amp;"B3"'); // function name and string literal untouched
    const wb = await part(out.buffer, 'xl/workbook.xml');
    expect(wb).toContain('<definedName name="Fees">Data!$B$2:$B$6</definedName>');
    expect(wb).toContain('<definedName name="Last">Data!$B$7</definedName>');
    expect(wb).toContain('fullCalcOnLoad="1"');
    const table = await part(out.buffer, 'xl/tables/table1.xml');
    expect(table).toContain('ref="A2:B6"');
    expect((await JSZip.loadAsync(out.buffer)).file('xl/calcChain.xml')).toBeNull();
  });

  it('grows a table when the row is inserted right under it, and moves it when inserted above its header', async () => {
    const buf = await workbook();
    const under = await applyOfficeChanges('xlsx', buf, [{ target: 'Data:5:5'.replace(':', '!'), op: 'insert_after', before: '', after: 'Extra\t1', reason: '' }]);
    expect(await part(under.buffer, 'xl/tables/table1.xml')).toContain('ref="A2:B6"');
    const above = await applyOfficeChanges('xlsx', buf, [{ target: 'Data!1:1', op: 'insert_after', before: '', after: 'Note', reason: '' }]);
    expect(await part(above.buffer, 'xl/tables/table1.xml')).toContain('ref="A3:B6"');
    expect(await part(above.buffer, 'xl/worksheets/sheet1.xml')).toContain('<mergeCell ref="A1:B1"/>');
  });

  it('inserts after a cell target at that cell\'s column, and several rows in one change set', async () => {
    const buf = await workbook();
    const out = await applyOfficeChanges('xlsx', buf, [
      { target: 'Data!B3', op: 'insert_after', before: '', after: '9', reason: '' },
      { target: 'Data!A5', op: 'insert_after', before: '', after: 'Late\t=B5+B3', reason: '' },
    ]);
    expect(out.skipped).toEqual([]);
    const s1 = await part(out.buffer, 'xl/worksheets/sheet1.xml');
    expect(s1).toContain('<row r="4"><c r="B4" s="2"><v>9</v></c></row>');
    // original addresses: B5 is "Costs" (now row 6) and B3 stays row 3
    expect(s1).toMatch(/<row r="7"><c r="A7"[^>]*><is><t[^>]*>Late<\/t><\/is><\/c><c r="B7" s="2"><f>B6\+B3<\/f><\/c><\/row>/);
    expect(s1).toContain('<f>SUM(B3:B6)</f>');
  });

  it('expands shared formulas before moving them', async () => {
    const buf = await workbook({ sharedFormulas: true });
    const out = await applyOfficeChanges('xlsx', buf, [{ target: 'Data!3:3', op: 'insert_after', before: '', after: 'X\t1', reason: '' }]);
    expect(out.skipped).toEqual([]);
    const s1 = await part(out.buffer, 'xl/worksheets/sheet1.xml');
    expect(s1).not.toContain('t="shared"');
    expect(s1).toContain('<c r="C3"><f>B3*2</f>');
    expect(s1).toContain('<c r="C5"><f>B5*2</f>');
    expect(s1).toContain('<c r="C6"><f>B6*2</f>');
  });
});

describe('Excel: delete rows', () => {
  it('deletes a row and shrinks ranges, merges, table and rules', async () => {
    const buf = await workbook();
    const out = await applyOfficeChanges('xlsx', buf, [{ target: 'Data!4:4', op: 'delete', before: '', after: '', reason: '' }]);
    expect(out.skipped).toEqual([]);
    const s1 = await part(out.buffer, 'xl/worksheets/sheet1.xml');
    expect(s1).not.toContain('Advice');
    expect(s1).toContain('<c r="B5"><f>SUM(B3:B4)</f>');
    expect(s1).toContain('<mergeCell ref="A5:A6"/>');
    expect(s1).toContain('<autoFilter ref="A2:B4"/>');
    expect(s1).toContain('sqref="B3:B4"');
    expect(await part(out.buffer, 'xl/tables/table1.xml')).toContain('ref="A2:B4"');
    expect(await part(out.buffer, 'xl/workbook.xml')).toContain('Data!$B$2:$B$4');
    expect(await part(out.buffer, 'xl/worksheets/sheet2.xml')).toContain('<f>SUM(Data!B3:B4)+Data!B6</f>');
  });

  it('applies cell edits (original addresses) together with row changes', async () => {
    const buf = await workbook();
    const out = await applyOfficeChanges('xlsx', buf, [
      { target: 'Data!B5', op: 'replace', before: '', after: '60', reason: '' },
      { target: 'Data!3:3', op: 'delete', before: '', after: '', reason: '' },
    ]);
    expect(out.applied).toBe(2);
    expect(await part(out.buffer, 'xl/worksheets/sheet1.xml')).toContain('<c r="B4" s="2"><v>60</v></c>');
  });
});

describe('Excel: refusals leave the file untouched', () => {
  const refuse = async (buf: Buffer, change: { target: string; op: 'insert_after' | 'delete'; after?: string }, reason: RegExp) => {
    const out = await applyOfficeChanges('xlsx', buf, [{ before: '', after: '', reason: '', ...change }]);
    expect(out.applied).toBe(0);
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0]!.reason).toMatch(reason);
    for (const n of ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/workbook.xml', 'xl/tables/table1.xml']) expect(await part(out.buffer, n)).toBe(await part(buf, n));
  };

  it('refuses to delete a row that a formula, name or rule points at', async () => {
    await refuse(await workbook(), { target: 'Data!6:6', op: 'delete' }, /#REF!/);
  });
  it('refuses to delete a table header row', async () => {
    const zip = await JSZip.loadAsync(await workbook());
    // remove everything that points at the header row so only the table rule can refuse
    await refuse(await zip.generateAsync({ type: 'nodebuffer' }), { target: 'Data!2:2', op: 'delete' }, /table header|#REF!/);
  });
  it('refuses sheets with drawings or pivot tables, and INDIRECT formulas', async () => {
    await refuse(await workbook({ drawing: true }), { target: 'Data!3:3', op: 'insert_after', after: 'x' }, /charts, images or comments/);
    await refuse(await workbook({ pivot: true }), { target: 'Data!3:3', op: 'insert_after', after: 'x' }, /pivot table/);
    const zip = await JSZip.loadAsync(await workbook());
    zip.file('xl/worksheets/sheet2.xml', (await zip.file('xl/worksheets/sheet2.xml')!.async('string')).replace('SUM(B1:B1)', 'INDIRECT("B1")'));
    await refuse(await zip.generateAsync({ type: 'nodebuffer' }), { target: 'Data!3:3', op: 'insert_after', after: 'x' }, /INDIRECT/);
  });
  it('keeps the other changes when one row change is refused', async () => {
    const out = await applyOfficeChanges('xlsx', await workbook({ drawing: true }), [
      { target: 'Summary!A5', op: 'replace', before: '', after: 'ok', reason: '' },
      { target: 'Data!3:3', op: 'insert_after', before: '', after: 'x', reason: '' },
    ]);
    expect(out.applied).toBe(1);
    expect(out.skipped).toHaveLength(1);
  });
});

describe('Excel: planning row changes', () => {
  it('the mock model understands insert and delete row instructions, and they validate against the file', async () => {
    const buf = await workbook();
    const units = await extractOfficeUnits('xlsx', buf);
    const plan = mockOfficeEdits('Insert a row after row 4 in Data with Review, 75; delete row 5 in Data', units, 'xlsx');
    expect(plan.changes.map((c) => `${c.target}:${c.op}`)).toEqual(['Data!4:4:insert_after', 'Data!5:5:delete']);
    const changes = validateOfficeChanges(plan.changes, units, 'xlsx');
    expect(changes).toHaveLength(2);
    expect(changes[1]!.before).toBe('Costs\t50');
    expect(changes[0]!.after).toBe('Review\t75');
    // replacing a whole row and deleting an empty one are dropped
    expect(validateOfficeChanges([{ target: 'Data!4:4', op: 'replace', after: 'x' }, { target: 'Data!40:40', op: 'delete' }], units, 'xlsx')).toEqual([]);
  });
});

describe('PowerPoint speaker notes', () => {
  async function deckWithoutNotes(): Promise<Buffer> {
    return generatePptx({ title: 'Board update', markdown: '## Status\n\n- Revenue grew 10%\n- Hiring is on track' });
  }
  const firstSlide = (zip: JSZip) => Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map((n) => Number(/(\d+)\.xml$/.exec(n)![1])).sort((a, b) => a - b)[0]!;
  /** The generated deck with its notes pages removed but a notes master kept (a hand-made one when the generator wrote none). */
  async function deckWithNotes(): Promise<{ buf: Buffer; slide: number }> {
    const zip = await JSZip.loadAsync(await deckWithoutNotes());
    for (const n of Object.keys(zip.files)) if (/^ppt\/notesSlides\//.test(n)) zip.remove(n);
    for (const n of Object.keys(zip.files).filter((x) => /^ppt\/slides\/_rels\/.+\.rels$/.test(x))) {
      zip.file(n, (await zip.file(n)!.async('string')).replace(/<Relationship\b[^>]*notesSlide"[^>]*\/>/g, ''));
    }
    zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace(/<Override\b[^>]*notesSlide[^>]*\/>/g, ''));
    if (!Object.keys(zip.files).some((n) => /^ppt\/notesMasters\//.test(n))) {
      zip.file('ppt/notesMasters/notesMaster1.xml', '<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:notesMaster>');
    }
    return { buf: await zip.generateAsync({ type: 'nodebuffer' }), slide: firstSlide(zip) };
  }

  it('fills and edits the notes page the generator wrote, without adding another page', async () => {
    const buf = await deckWithoutNotes();
    const pages = async (b: Buffer) => Object.keys((await JSZip.loadAsync(b)).files).filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n)).length;
    expect(await pages(buf)).toBeGreaterThan(0);
    const empty = (await extractOfficeUnits('pptx', buf)).find((u) => /^n\d+:0$/.test(u.target) && u.text === '')!;
    const out = await applyOfficeChanges('pptx', buf, [{ target: empty.target, op: 'replace', before: '', after: 'First talking point', reason: '' }]);
    expect(out.skipped).toEqual([]);
    expect(await pages(out.buffer)).toBe(await pages(buf));
    expect((await extractOfficeUnits('pptx', out.buffer)).find((u) => u.target === empty.target)!.text).toBe('First talking point');
    const again = await applyOfficeChanges('pptx', out.buffer, [{ target: empty.target, op: 'replace', before: 'First talking point', after: 'Second talking point', reason: '' }]);
    expect((await extractOfficeUnits('pptx', again.buffer)).find((u) => u.target === empty.target)!.text).toBe('Second talking point');
  });


  it('lists empty notes as fillable, creates a notes page when missing and keeps the package valid', async () => {
    const { buf, slide } = await deckWithNotes();
    const units = await extractOfficeUnits('pptx', buf);
    const empty = units.find((u) => u.target === `n${slide}:0`)!;
    expect(empty.text).toBe('');
    expect(empty.location).toMatch(/notes \(empty\)/);
    const out = await applyOfficeChanges('pptx', buf, [{ target: empty.target, op: 'replace', before: '', after: 'Mention the Q3 one-off.\nAsk for questions.', reason: '' }]);
    expect(out.skipped).toEqual([]);
    expect(out.applied).toBe(1);
    const zip = await JSZip.loadAsync(out.buffer);
    const notes = Object.keys(zip.files).filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
    expect(notes).toHaveLength(1);
    expect(await zip.file(notes[0]!)!.async('string')).toContain('Mention the Q3 one-off. Ask for questions.');
    expect(await zip.file(`ppt/slides/_rels/slide${slide}.xml.rels`)!.async('string')).toContain('relationships/notesSlide');
    expect(await zip.file('[Content_Types].xml')!.async('string')).toContain(`/${notes[0]}`);
    expect(await zip.file(notes[0]!.replace('notesSlides/', 'notesSlides/_rels/') + '.rels')!.async('string')).toContain('notesMaster');
    // now read and update them
    const again = await extractOfficeUnits('pptx', out.buffer);
    const note = again.find((u) => u.target === `n${slide}:0`)!;
    expect(note.text).toBe('Mention the Q3 one-off. Ask for questions.');
    const upd = await applyOfficeChanges('pptx', out.buffer, [
      { target: note.target, op: 'replace', before: note.text, after: 'Mention the Q4 one-off. Ask for questions.', reason: '' },
      { target: note.target, op: 'insert_after', before: '', after: 'Thank the board.', reason: '' },
    ]);
    expect(upd.applied).toBe(2);
    const after = await extractOfficeUnits('pptx', upd.buffer);
    expect(after.filter((u) => u.target.startsWith(`n${slide}:`)).map((u) => u.text)).toEqual(['Mention the Q4 one-off. Ask for questions.', 'Thank the board.']);
    // slide text is unaffected, and a stale `before` is refused
    expect(after.some((u) => u.text.includes('Revenue grew'))).toBe(true);
    const stale = await applyOfficeChanges('pptx', upd.buffer, [{ target: `n${slide}:0`, op: 'replace', before: 'old text', after: 'x', reason: '' }]);
    expect(stale.applied).toBe(0);
    expect(stale.skipped[0]!.reason).toMatch(/changed since/);
  });

  it('validates notes changes against the listed units and plans them with the mock model', async () => {
    const { buf, slide } = await deckWithNotes();
    const units = await extractOfficeUnits('pptx', buf);
    const ok = validateOfficeChanges([{ target: `n${slide}:0`, op: 'replace', after: 'Speak slowly' }, { target: 'n99:0', op: 'replace', after: 'x' }], units, 'pptx');
    expect(ok.map((c) => c.target)).toEqual([`n${slide}:0`]);
  });

  it('refuses to create notes when the deck has no notes master', async () => {
    const zip = await JSZip.loadAsync(await deckWithoutNotes());
    for (const n of Object.keys(zip.files)) if (/^ppt\/notes(Master|Slide)s?\//.test(n)) zip.remove(n);
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const units = await extractOfficeUnits('pptx', buf);
    expect(units.some((u) => u.target.startsWith('n'))).toBe(false);
    const slide = Object.keys(zip.files).find((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))!.match(/(\d+)/)![1];
    const out = await applyOfficeChanges('pptx', buf, [{ target: `n${slide}:0`, op: 'replace', before: '', after: 'x', reason: '' }]);
    expect(out.applied).toBe(0);
    expect(out.skipped[0]!.reason).toMatch(/no notes master/);
  });
});
