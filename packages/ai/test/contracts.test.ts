import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeContractHistory, contractTrend, type ContractVersionDTO } from '@edura/shared';
import {
  AlignmentType, Document, Footer, Header, HeadingLevel, LevelFormat, Packer, Paragraph, Table, TableCell, TableRow, TextRun,
} from 'docx';
import { buildRedlineDocx } from '../src/contracts/redline.js';
import { applyRedlineToDocx } from '../src/contracts/redline-docx.js';
import { locateClause, mockIntake, mockRuleFinding, resolveClauseText, type ContractRuleLike } from '../src/contracts/heuristics.js';
import { CONTRACT_PLAYBOOK_TEMPLATES } from '../src/contracts/templates.js';
import { CONTRACT_INTAKE_SYSTEM, CONTRACT_OBLIGATIONS_SCHEMA, CONTRACT_PLAYBOOK_SCHEMA, CONTRACT_RULE_SCHEMA, CONTRACT_SUMMARY_SCHEMA, contractIntakeSchema } from '../src/contracts/prompts.js';

/** A synthetic SaaS MSA with obvious positions for the "SaaS MSA (customer)" playbook. */
export const SYNTHETIC_MSA = `MASTER SUBSCRIPTION AGREEMENT

This Master Subscription Agreement is made between Northwind Analytics Inc., a Delaware corporation (the "Supplier"), and Contoso Legal LLP (the "Customer").

1. Services
1.1 The Supplier shall make the Service available to the Customer in accordance with the Documentation.

2. Fees and Payment
2.1 The Customer shall pay each invoice within 7 days of the invoice date. Late payments bear interest of 2 percent per month.

3. Term and Termination
3.1 Either party may terminate this Agreement for material breach that is not cured within 30 days of written notice.

4. Limitation of Liability
4.1 The Supplier's total aggregate liability shall not exceed the fees paid by the Customer in the month preceding the claim, and the Supplier shall have no liability for data breaches.

5. Governing Law and Jurisdiction
5.1 This Agreement is governed by the laws of the State of New York and the state and federal courts in New York County have exclusive jurisdiction.

6. General
6.1 This Agreement is the entire agreement between the parties. The Supplier shall deliver a usage report to the Customer annually.
`;

const msa = CONTRACT_PLAYBOOK_TEMPLATES.find((t) => t.name === 'SaaS MSA (customer)')!;
const rule = (title: string): ContractRuleLike => msa.rules.find((r) => r.title === title)!;
/** The synthetic contract split the way a chunker would (one passage per clause block). */
const passages = SYNTHETIC_MSA.split(/\n(?=\d+\. )/).map((text, i) => ({ index: i + 1, text, section: null }));

function hasAdditionalPropsFalse(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return true;
  const s = schema as Record<string, unknown>;
  if (s.type === 'object') {
    if (s.additionalProperties !== false) return false;
    const props = Object.keys((s.properties ?? {}) as object);
    if (JSON.stringify([...props].sort()) !== JSON.stringify([...((s.required ?? []) as string[])].sort())) return false;
  }
  return Object.values(s).every((v) => (Array.isArray(v) ? v.every(hasAdditionalPropsFalse) : hasAdditionalPropsFalse(v)));
}

describe('contract playbook templates', () => {
  it('ships the two example playbooks with 8-12 rules each', () => {
    expect(CONTRACT_PLAYBOOK_TEMPLATES.map((t) => t.name)).toEqual(['Mutual NDA (recipient)', 'SaaS MSA (customer)']);
    for (const t of CONTRACT_PLAYBOOK_TEMPLATES) {
      expect(t.rules.length).toBeGreaterThanOrEqual(8);
      expect(t.rules.length).toBeLessThanOrEqual(12);
      for (const r of t.rules) expect(r.redFlags.length).toBeGreaterThan(0);
    }
  });

  it('structured-output schemas are strict (additionalProperties false, all properties required)', () => {
    for (const s of [CONTRACT_RULE_SCHEMA, CONTRACT_SUMMARY_SCHEMA, CONTRACT_OBLIGATIONS_SCHEMA, CONTRACT_PLAYBOOK_SCHEMA, contractIntakeSchema(['a', 'b']), contractIntakeSchema([])]) {
      expect(hasAdditionalPropsFalse(s)).toBe(true);
    }
    expect(CONTRACT_INTAKE_SYSTEM.length).toBeGreaterThan(100);
  });
});

describe('mock rule heuristic', () => {
  it('labels obvious matches and quotes the exact clause text', () => {
    const liability = mockRuleFinding(rule('Limitation of liability'), passages);
    expect(liability.label).toBe('deviates');
    expect(liability.clauseText).toMatch(/^4\.1 The Supplier's total aggregate liability/);
    expect(SYNTHETIC_MSA.includes(liability.clauseText!)).toBe(true);
    expect(liability.explanation.startsWith('(mock) ')).toBe(true);
    expect(liability.explanation).toContain('[[c:5]]');
    expect(liability.suggestedRedline?.startsWith('4.1 ')).toBe(true);

    const law = mockRuleFinding(rule('Governing law and jurisdiction'), passages);
    expect(law.label).toBe('aligned');
    expect(law.suggestedRedline).toBeNull();
    expect(law.clauseText).toContain('laws of the State of New York');

    const payment = mockRuleFinding(rule('Payment terms'), passages);
    expect(payment.label).toBe('deviates');

    const dp = mockRuleFinding(rule('Data protection and security'), passages);
    expect(dp.label).toBe('not_found');
    expect(dp.clauseText).toBeNull();
    expect(locateClause(rule('Change of control'), passages)).toBeNull();
  });

  it('resolves a model-quoted clause back to the verbatim document text', () => {
    const exact = "4.1 The Supplier's total aggregate liability shall not exceed the fees paid";
    expect(resolveClauseText(exact, passages, SYNTHETIC_MSA)).toMatchObject({ text: exact, exact: true, passageIndex: 5 });
    // Whitespace and curly quotes normalised by the model.
    const r = resolveClauseText("4.1  The Supplier’s total aggregate\nliability shall not exceed", passages, SYNTHETIC_MSA);
    expect(r.exact).toBe(true);
    expect(SYNTHETIC_MSA.includes(r.text!)).toBe(true);
    // A paraphrase of one clause maps to the unit it came from.
    const p = resolveClauseText('The Supplier total aggregate liability shall not exceed fees paid by the Customer in the month preceding the claim, and the Supplier shall have no liability for data breaches', passages, SYNTHETIC_MSA);
    expect(p.exact).toBe(true);
    expect(p.text).toMatch(/^4\.1 /);
    expect(resolveClauseText('Something that is not in the contract at all, about pizza', passages, SYNTHETIC_MSA).exact).toBe(false);
  });

  it('mock intake detects type, counterparty and the matching playbook', () => {
    const r = mockIntake({ fileName: 'msa.txt', text: SYNTHETIC_MSA, playbooks: [{ id: 'nda', name: 'Mutual NDA (recipient)', contractType: 'NDA' }, { id: 'msa', name: 'SaaS MSA (customer)', contractType: 'MSA' }] });
    expect(r).toMatchObject({ title: 'MASTER SUBSCRIPTION AGREEMENT', contractType: 'MSA', playbookId: 'msa' });
    expect(r.counterparty).toContain('Contoso Legal LLP');
  });
});

describe('redline docx', () => {
  async function documentXml(buf: Buffer) {
    const zip = await JSZip.loadAsync(buf);
    return { doc: await zip.file('word/document.xml')!.async('string'), settings: await zip.file('word/settings.xml')?.async('string') ?? '' };
  }

  it('writes real tracked changes (w:del + w:ins by Edura) for accepted clauses', async () => {
    const original = "4.1 The Supplier's total aggregate liability shall not exceed the fees paid by the Customer in the month preceding the claim, and the Supplier shall have no liability for data breaches.";
    const out = await buildRedlineDocx({
      title: 'MSA', text: SYNTHETIC_MSA, author: 'Edura', date: new Date('2026-01-02T03:04:05Z'),
      changes: [
        { original, replacement: '4.1 Each party\'s aggregate liability is capped at the fees paid in the 12 months before the claim.', label: 'Limitation of liability' },
        { original: 'Text that does not exist in the contract', replacement: 'x', label: 'Ghost rule' },
        { original: null, replacement: 'Data protection. The Supplier processes personal data only on documented instructions.', label: 'Data protection' },
      ],
    });
    expect(out.applied).toBe(2);
    expect(out.unmatched).toEqual(['Ghost rule']);
    expect(out.buffer.subarray(0, 2).toString()).toBe('PK');
    const { doc, settings } = await documentXml(out.buffer);
    expect(doc).toMatch(/<w:del [^>]*w:author="Edura"[^>]*>/);
    expect(doc).toMatch(/<w:ins [^>]*w:author="Edura"[^>]*>/);
    expect(doc).toContain('w:date="2026-01-02T03:04:05Z"');
    expect(doc).toContain('<w:delText');
    expect(doc).toContain('in the month preceding the claim');
    expect(doc).toContain('capped at the fees paid in the 12 months');
    expect(doc).toContain('The Supplier processes personal data only on documented instructions.');
    // Untouched text stays as normal runs; the deletion is inside w:del, not a plain w:t.
    expect(doc).toContain('governed by the laws of the State of New York');
    const delBlock = doc.match(/<w:del [\s\S]*?<\/w:del>/)![0];
    expect(delBlock).toContain('total aggregate liability');
    expect(settings).toContain('trackRevisions');
    // Revision ids are unique
    const ids = [...doc.matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('handles a clause that spans several lines', async () => {
    const text = 'A.\n1. First line of clause\ncontinues here.\nB.';
    const out = await buildRedlineDocx({ title: 't', text, changes: [{ original: '1. First line of clause\ncontinues here.', replacement: '1. Replacement.' }] });
    const { doc } = await documentXml(out.buffer);
    expect((doc.match(/<w:del /g) ?? []).length).toBe(2);
    expect((doc.match(/<w:ins /g) ?? []).length).toBe(1);
  });
});

describe('redline inside the original docx', () => {
  const AUTHOR = 'Edura Reviewer';
  const DATE = new Date('2026-03-04T05:06:07Z');

  async function fixtureDocx(): Promise<Buffer> {
    const doc = new Document({
      creator: 'Fixture',
      styles: { default: { document: { run: { font: 'Garamond', size: 24 } } } },
      numbering: {
        config: [{
          reference: 'clauses',
          levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START }],
        }],
      },
      sections: [{
        headers: { default: new Header({ children: [new Paragraph('Confidential - draft')] }) },
        footers: { default: new Footer({ children: [new Paragraph('Page footer')] }) },
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: 'MASTER SERVICES AGREEMENT', bold: true })] }),
          new Paragraph({ numbering: { reference: 'clauses', level: 0 }, children: [new TextRun('Payment is due within 60 days of invoice.')] }),
          new Paragraph({
            numbering: { reference: 'clauses', level: 0 },
            children: [
              new TextRun({ text: 'Liability.', bold: true }),
              new TextRun(" The Supplier's "),
              new TextRun({ text: 'total liability', bold: true }),
              new TextRun({ text: ' shall not exceed', italics: true }),
              new TextRun(' the fees paid in the month before the claim.'),
            ],
          }),
          new Paragraph({ children: [new TextRun('Termination. Either party may terminate this Agreement')] }),
          new Paragraph({ children: [new TextRun("on ninety days' notice in writing.")] }),
          new Table({
            rows: [new TableRow({
              children: [
                new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: 'Governing law', bold: true })] })] }),
                new TableCell({ children: [new Paragraph('This Agreement is governed by the laws of England.')] }),
              ],
            })],
          }),
          new Paragraph('Signed by the parties.'),
        ],
      }],
    });
    return Packer.toBuffer(doc);
  }

  const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

  /** Visible text after accepting or rejecting every tracked change; paragraphs joined by '\n'. */
  function view(xml: string, mode: 'accept' | 'reject' | 'plain'): string {
    let x = xml;
    if (mode === 'accept') x = x.replace(/<w:del\b[^>]*[^/]>[\s\S]*?<\/w:del>/g, '');
    if (mode === 'reject') {
      x = x.replace(/<w:ins\b[^>]*[^/]>[\s\S]*?<\/w:ins>/g, '').replace(/<w:delText\b/g, '<w:t').replace(/<\/w:delText>/g, '</w:t>');
    }
    // A removed paragraph mark (deleted on accept, inserted on reject) merges the paragraph with the next one.
    const mergeMark = mode === 'accept' ? /<w:pPr>[\s\S]*<w:rPr>[\s\S]*<w:del\b[^>]*\/>[\s\S]*<\/w:pPr>/
      : mode === 'reject' ? /<w:pPr>[\s\S]*<w:rPr>[\s\S]*<w:ins\b[^>]*\/>[\s\S]*<\/w:pPr>/ : null;
    let out = '';
    for (const m of x.matchAll(/<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
      const inner = m[1] ?? '';
      const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(inner)?.[0] ?? '';
      const content = inner.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, '');
      for (const t of content.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
        out += t[0] === '<w:tab/>' ? '\t' : t[0] === '<w:br/>' ? '\n' : decodeXml(t[1] ?? '');
      }
      if (!(mergeMark && mergeMark.test(pPr))) out += '\n';
    }
    return out.replace(/\n$/, '');
  }

  async function parts(buf: Buffer): Promise<Map<string, Uint8Array>> {
    const zip = await JSZip.loadAsync(buf);
    const out = new Map<string, Uint8Array>();
    for (const f of Object.values(zip.files)) if (!f.dir) out.set(f.name, await f.async('uint8array'));
    return out;
  }

  it('applies tracked changes in place, keeping formatting and every other part untouched', async () => {
    const original = await fixtureDocx();
    const before = await parts(original);
    const docBefore = Buffer.from(before.get('word/document.xml')!).toString('utf8');
    const plain = view(docBefore, 'plain');
    expect(plain).toContain("The Supplier's total liability shall not exceed the fees paid");

    const out = await applyRedlineToDocx({
      original, author: AUTHOR, date: DATE,
      changes: [
        { original: 'within 60 days', replacement: 'within 30 days', label: 'Payment' },
        {
          original: "Supplier's total liability shall not exceed the fees paid in the month",
          replacement: "Supplier's aggregate liability is capped at the fees paid in the 12 months", label: 'Liability',
        },
        // mammoth-style text: paragraphs separated by a blank line
        { original: "may terminate this Agreement\n\non ninety days' notice", replacement: "may terminate on thirty days' notice\n\nNotice must be given", label: 'Termination' },
        { original: 'the laws of England', replacement: 'the laws of the State of New York', label: 'Governing law' },
        { original: null, replacement: 'Data protection. The Supplier processes personal data only on documented instructions.', label: 'DPA' },
        { original: 'Text that does not exist in the contract', replacement: 'x', label: 'Ghost rule' },
        { original: 'within 60 days of invoice', replacement: 'overlaps the first change', label: 'Overlap' },
      ],
    });
    expect(out.applied).toBe(5);
    expect(out.unmatched).toEqual(['Ghost rule', 'Overlap']);

    const after = await parts(out.buffer);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [name, bytes] of before) {
      if (name === 'word/document.xml' || name === 'word/settings.xml') continue;
      expect(Buffer.from(after.get(name)!).equals(Buffer.from(bytes)), `${name} unchanged`).toBe(true);
    }
    expect(before.has('word/styles.xml') && before.has('word/numbering.xml')).toBe(true);

    const doc = Buffer.from(after.get('word/document.xml')!).toString('utf8');
    const settings = Buffer.from(after.get('word/settings.xml')!).toString('utf8');
    expect(settings).toMatch(/<w:trackRevisions\/>/);
    expect(doc.startsWith('<?xml')).toBe(true);

    // Untouched paragraphs are byte-identical, formatting included.
    const heading = /<w:p>(?:(?!<\/w:p>)[\s\S])*MASTER SERVICES AGREEMENT[\s\S]*?<\/w:p>/.exec(docBefore)![0];
    expect(heading).toContain('<w:b/>');
    expect(doc).toContain(heading);
    expect(doc).toMatch(/<w:numPr>/);
    // Bold "Liability." stays a plain bold run; deleted pieces keep their own bold / italic w:rPr.
    expect(doc).toMatch(/<w:r><w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t xml:space="preserve">Liability\.<\/w:t><\/w:r>/);
    const liabilityDel = /<w:del [^>]*>(?:(?!<\/w:del>)[\s\S])*total liability[\s\S]*?<\/w:del>/.exec(doc)![0];
    expect(liabilityDel).toContain('<w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:delText xml:space="preserve">total liability</w:delText></w:r>');
    expect(liabilityDel).toContain('<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:delText xml:space="preserve"> shall not exceed</w:delText></w:r>');
    expect(liabilityDel).toContain('<w:r><w:delText xml:space="preserve"> the fees paid in the month</w:delText></w:r>');
    // Split run: the untouched head of the plain run stays a normal w:t.
    expect(doc).toContain('<w:t xml:space="preserve"> The </w:t>');
    expect(doc).toContain('<w:delText xml:space="preserve">within 60 days</w:delText>');
    expect(doc).toContain('<w:t xml:space="preserve"> before the claim.</w:t>');
    expect(doc).toMatch(new RegExp(`<w:del w:id="\\d+" w:author="${AUTHOR}" w:date="2026-03-04T05:06:07Z">`));
    expect(doc).toMatch(new RegExp(`<w:ins w:id="\\d+" w:author="${AUTHOR}" w:date="2026-03-04T05:06:07Z">`));
    // Paragraph mark between the two termination paragraphs is deleted; the 2-paragraph replacement adds one.
    expect(doc).toMatch(/<w:pPr><w:rPr><w:del w:id="\d+"[^>]*\/><\/w:rPr><\/w:pPr>/);
    expect(doc).toMatch(/<w:pPr><w:rPr><w:ins w:id="\d+"[^>]*\/><\/w:rPr><\/w:pPr>/);
    // The table-cell change stays in its cell.
    expect(doc).toMatch(/<w:tc>(?:(?!<\/w:tc>)[\s\S])*<w:delText[^>]*>the laws of England<\/w:delText>[\s\S]*?the laws of the State of New York[\s\S]*?<\/w:tc>/);

    const ids = [...doc.matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(8);
    expect(new Set(ids).size).toBe(ids.length);

    expect(view(doc, 'reject')).toBe(plain);
    const expected = plain
      .replace('within 60 days', 'within 30 days')
      .replace("Supplier's total liability shall not exceed the fees paid in the month", "Supplier's aggregate liability is capped at the fees paid in the 12 months")
      .replace("may terminate this Agreement\non ninety days' notice", "may terminate on thirty days' notice\nNotice must be given")
      .replace('the laws of England', 'the laws of the State of New York')
      + '\nData protection. The Supplier processes personal data only on documented instructions.';
    expect(view(doc, 'accept')).toBe(expected);

    // Ingestion reads the result with its tracked changes visible (Phase 7): insertions as [+...+], deletions as [-...-],
    // so Assist can tell what was proposed rather than silently accepting it.
    const retrieval = await import('@edura/retrieval').catch(() => null);
    if (retrieval) {
      const parsed = await retrieval.parseDocument(out.buffer, 'docx');
      expect(parsed.text).toContain('[+the laws of the State of New York+]');
      expect(parsed.text).toContain('[-the laws of England-]');
      expect(parsed.text).toContain('[+Notice must be given+] in writing.');
    }
  });

  it('enables existing trackRevisions settings and avoids existing revision ids', async () => {
    const zip = await JSZip.loadAsync(await fixtureDocx());
    const docXml = (await zip.file('word/document.xml')!.async('string'))
      .replace('Signed by the parties.', 'Signed by the</w:t></w:r><w:ins w:id="41" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:r><w:t xml:space="preserve"> parties.');
    zip.file('word/document.xml', docXml.replace(/(<w:t xml:space="preserve"> parties\.)<\/w:t><\/w:r>/, '$1</w:t></w:r></w:ins>'));
    const settings = (await zip.file('word/settings.xml')!.async('string')).replace(/<w:trackRevisions[^>]*\/>/, '');
    zip.file('word/settings.xml', settings.replace(/(<w:settings\b[^>]*>)/, '$1<w:zoom w:percent="100"/><w:trackRevisions w:val="false"/>'));
    const input = await zip.generateAsync({ type: 'nodebuffer' });
    // valid xml for our fixture?
    expect(docXml.split('<w:ins w:id="41"').length).toBe(2);

    const out = await applyRedlineToDocx({ original: input, author: AUTHOR, changes: [{ original: 'Signed by the parties', replacement: 'Executed by both parties' }] });
    expect(out.applied).toBe(1);
    const o = await JSZip.loadAsync(out.buffer);
    const doc = await o.file('word/document.xml')!.async('string');
    const s = await o.file('word/settings.xml')!.async('string');
    expect(s).toContain('<w:zoom w:percent="100"/><w:trackRevisions/>');
    const ids = [...doc.matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map((m) => Number(m[1]));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((i) => i !== 41).every((i) => i > 41)).toBe(true);
    // Deleting text inside someone else's insertion nests w:del in that w:ins; our insertion is not nested.
    expect(doc).toMatch(/<w:ins w:id="41"[^>]*><w:del [^>]*><w:r><w:delText xml:space="preserve"> parties<\/w:delText>/);
    expect(doc).not.toMatch(/<w:ins w:id="41"[^>]*>(?:(?!<\/w:ins>)[\s\S])*<w:ins /);
    expect(view(doc, 'accept')).toContain('Executed by both parties.');
  });

  it('rejects input that is not a docx so the caller can fall back', async () => {
    await expect(applyRedlineToDocx({ original: Buffer.from('plain text'), changes: [] })).rejects.toThrow();
  });
});

describe('negotiation history', () => {
  const v = (n: number): ContractVersionDTO => ({ id: `v${n}`, versionNumber: n, fileId: `f${n}`, fileName: `v${n}.docx`, fileStatus: 'ready', note: '', createdBy: 'u', createdAt: new Date(2026, 0, n).toISOString() });
  it('computes per-rule labels per version and the trend', () => {
    expect(contractTrend('deviates', 'aligned')).toBe('improved');
    expect(contractTrend('aligned', 'needs_review')).toBe('worsened');
    expect(contractTrend('aligned', 'aligned')).toBe('unchanged');
    const h = computeContractHistory([v(2), v(1)], [
      { id: 'a1', versionId: 'v1', ruleId: 'r1', ruleTitle: 'Liability', label: 'deviates', status: 'done', ordinal: 0 },
      { id: 'a2', versionId: 'v2', ruleId: 'r1', ruleTitle: 'Liability', label: 'aligned', status: 'done', ordinal: 0 },
      { id: 'b1', versionId: 'v1', ruleId: 'r2', ruleTitle: 'Law', label: 'aligned', status: 'done', ordinal: 1 },
      { id: 'b2', versionId: 'v2', ruleId: 'r2', ruleTitle: 'Law', label: 'deviates', status: 'done', ordinal: 1 },
      { id: 'c2', versionId: 'v2', ruleId: 'r3', ruleTitle: 'Payment', label: 'needs_review', status: 'done', ordinal: 2 },
    ]);
    expect(h.versions.map((x) => x.versionNumber)).toEqual([1, 2]);
    expect(h.rows.map((r) => [r.ruleTitle, r.trend])).toEqual([['Liability', 'improved'], ['Law', 'worsened'], ['Payment', 'new']]);
    expect(h.rows[0]!.cells.map((c) => c.label)).toEqual(['deviates', 'aligned']);
  });
});

// ───────────────────────── DB-backed mock review (Postgres + Redis + embeddings) ─────────────────────────

const db = await import('@edura/db');
db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from contract_findings limit 1`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const hasDb = await dbReachable();

describe.skipIf(!hasDb)('mock contract review end to end (worker logic)', () => {
  let workspaceId: string; let userId: string; let contractId: string; let fileId: string;

  beforeAll(async () => {
    const llm = await import('../src/llm/index.js');
    llm.setLLMForTesting(new llm.MockProvider());
    llm.setUsageSinkForTesting(async () => undefined);
    const { DEFAULT_WORKSPACE_SETTINGS } = await import('@edura/shared');
    const d = db.getDb();
    const [u] = await d.insert(db.users).values({ email: `contracts-${Date.now()}@ai-test.edura.test`, name: 'Contract Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: 'Contracts AI test', settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
    const retrieval = await import('@edura/retrieval');
    const f = await retrieval.saveUpload({ workspaceId, userId, name: 'northwind-msa.txt', mimeType: 'text/plain', buffer: Buffer.from(SYNTHETIC_MSA) });
    fileId = f.id;
    await retrieval.ingestFile(fileId);
    const [pb] = await d.insert(db.playbooks).values({ workspaceId, ownerId: userId, name: msa.name, contractType: 'MSA', published: true }).returning();
    await d.insert(db.playbookRules).values(msa.rules.map((r, i) => ({ playbookId: pb!.id, ordinal: i, ...r })));
    const [c] = await d.insert(db.contracts).values({ workspaceId, ownerId: userId, fileId, playbookId: pb!.id, title: 'Northwind MSA', counterparty: 'Northwind Analytics Inc.' }).returning();
    contractId = c!.id;
    await d.insert(db.contractVersions).values({ contractId, fileId, versionNumber: 1, createdBy: userId });
  }, 120_000);

  afterAll(async () => {
    const llm = await import('../src/llm/index.js');
    llm.setLLMForTesting(null);
    llm.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* not opened */ }
  });

  it('reviews every rule, labels the obvious ones and anchors citations to the exact clause', async () => {
    const { runContractReview } = await import('../src/contracts/review.js');
    const events: string[] = [];
    const out = await runContractReview(contractId, { emit: (e) => { events.push(e.type); } });
    expect(out).toMatchObject({ status: 'reviewed', done: msa.rules.length, failed: 0, summarized: true });
    expect(events).toContain('contract.finding');
    expect(events).toContain('contract.summary');

    const d = db.getDb();
    const findings = await d.select().from(db.contractFindings).where(db.eq(db.contractFindings.contractId, contractId));
    expect(findings).toHaveLength(msa.rules.length);
    const by = new Map(findings.map((f) => [f.ruleTitle, f]));
    expect(by.get('Limitation of liability')!.label).toBe('deviates');
    expect(by.get('Payment terms')!.label).toBe('deviates');
    expect(by.get('Governing law and jurisdiction')!.label).toBe('aligned');
    expect(by.get('Data protection and security')!.label).toBe('not_found');

    const text = (await (await import('@edura/retrieval')).getFileText(fileId))!.text;
    const liability = by.get('Limitation of liability')!;
    expect(text.includes(liability.clauseText!)).toBe(true);
    expect(liability.metadata).toMatchObject({ clauseExact: true, severity: 'high' });
    expect(liability.citations.length).toBeGreaterThan(0);
    const cit = liability.citations[0]!;
    expect(cit.target.kind).toBe('file');
    expect(cit.quote).toBe(liability.clauseText);
    expect(['verified', 'partial']).toContain(cit.verification);
    expect(liability.explanation).toMatch(/\[\[c:\d+\]\]/);

    const [c] = await d.select().from(db.contracts).where(db.eq(db.contracts.id, contractId));
    expect(c!.status).toBe('reviewed');
    expect(c!.summary).toMatch(/^\(mock\) /);
    expect(c!.summary).toContain('### Top issues');
    expect(c!.metadata).toMatchObject({ riskLevel: 'high' });
    expect(Array.isArray(c!.metadata.summaryCitations)).toBe(true);
  }, 120_000);

  it('a second orchestrator finds nothing to claim (no duplicate work)', async () => {
    const { runContractReview } = await import('../src/contracts/review.js');
    const out = await runContractReview(contractId, {});
    expect(out.done).toBe(0);
  });

  it('extracts obligations with citations', async () => {
    const { runContractObligations } = await import('../src/contracts/review.js');
    const n = await runContractObligations(contractId);
    expect(n).toBeGreaterThan(0);
    const rows = await db.getDb().select().from(db.obligations).where(db.eq(db.obligations.contractId, contractId));
    const pay = rows.find((o) => o.category === 'payment');
    expect(pay).toBeTruthy();
    expect(pay!.party).toBe('Customer');
    expect(pay!.timing).toMatch(/within 7 days/);
    expect(pay!.citations.length).toBeGreaterThan(0);
  }, 60_000);
});
