import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ASSIST_SETTINGS } from '@edura/shared';
import { MockProvider, setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import {
  assistModelCatalog, modelLabel, resolveAssistModel, writingStyleBlock,
} from '../src/assist-p7/settings.js';
import { listHelpArticles, parseHelpArticle, searchHelp } from '../src/assist-p7/help.js';
import { paragraphText, replaceParagraphText, translateDocx, translateText } from '../src/assist-p7/translate.js';
import { isAssistFeatureOn } from '../src/assist-p7/features.js';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function sampleDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/styles.xml', `<?xml version="1.0"?><w:styles ${W}><w:style w:styleId="Heading1"/></w:styles>`);
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document ${W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Termination</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Either party may </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>terminate</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> on 30 days &amp; notice.</w:t></w:r></w:p>
<w:p><w:r><w:t></w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Fees</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/></w:body></w:document>`);
  zip.file('word/footer1.xml', `<?xml version="1.0"?><w:ftr ${W}><w:p><w:r><w:t>Confidential</w:t></w:r></w:p></w:ftr>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Phase 7 Assist (A) — AI helpers', () => {
  beforeAll(() => { setLLMForTesting(new MockProvider()); setUsageSinkForTesting(async () => undefined); });
  afterAll(() => { setLLMForTesting(null); setUsageSinkForTesting(null); });

  it('feature gate is open without a workspace (G helper used when one is given)', async () => {
    expect(await isAssistFeatureOn('help')).toBe(true);
    expect(await isAssistFeatureOn('translate')).toBe(true);
  });

  it('builds the model catalogue from allowed tiers and the admin list', () => {
    const all = assistModelCatalog({ allowedModelTiers: ['deep', 'standard', 'fast'] }, DEFAULT_ASSIST_SETTINGS);
    expect(all.map((m) => m.tier)).toEqual(['deep', 'standard', 'fast']);
    expect(all.every((m) => m.allowed)).toBe(true);
    const fast = all.find((m) => m.tier === 'fast')!;
    const limited = assistModelCatalog({ allowedModelTiers: ['standard', 'fast'] }, { allowedModels: [fast.id], webSearchNotice: true });
    expect(limited.filter((m) => m.allowed).map((m) => m.id)).toEqual([fast.id]);
    expect(resolveAssistModel(fast.id, { allowedModelTiers: ['standard', 'fast'] }, { allowedModels: [fast.id], webSearchNotice: true })).toEqual({ model: fast.id, tier: 'fast' });
    const deep = all.find((m) => m.tier === 'deep')!;
    expect(resolveAssistModel(deep.id, { allowedModelTiers: ['standard', 'fast'] }, DEFAULT_ASSIST_SETTINGS)).toBeNull();
    expect(resolveAssistModel('auto', { allowedModelTiers: ['fast'] }, DEFAULT_ASSIST_SETTINGS)).toBeNull();
    expect(modelLabel('claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
  });

  it('renders a writing-style block with an example', () => {
    const block = writingStyleBlock({ name: 'House', instructions: 'Short sentences.', exampleText: 'We write plainly.' });
    expect(block).toContain('Writing style "House"');
    expect(block).toContain('<style_example>');
    expect(writingStyleBlock(null)).toBe('');
  });

  it('loads the in-repo help articles and ranks sections', () => {
    const list = listHelpArticles();
    expect(list.length).toBeGreaterThanOrEqual(8);
    expect(list.map((a) => a.slug)).toContain('translate');
    const hits = searchHelp('How do I translate a Word document?');
    expect(hits[0]!.slug).toBe('translate');
    const a = parseHelpArticle('x', '# Title\n\nIntro text.\n\n## Step one\n\nDo it.');
    expect(a.title).toBe('Title');
    expect(a.sections.map((s) => s.heading)).toEqual(['Overview', 'Step one']);
  });

  it('translates text paragraph by paragraph (mock model)', async () => {
    const out = await translateText('First clause.\n\nSecond clause.', { workspaceId: randomUUID(), userId: randomUUID(), targetLanguage: 'French' });
    expect(out.text).toBe('[French] First clause.\n\n[French] Second clause.');
    expect(out.paragraphs).toBe(2);
  });

  it('keeps paragraph and run properties when rebuilding a paragraph', () => {
    const p = '<w:p><w:pPr><w:pStyle w:val="X"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">A &amp; </w:t></w:r><w:r><w:t>B</w:t></w:r></w:p>';
    expect(paragraphText(p)).toBe('A & B');
    const r = replaceParagraphText(p, 'C < D');
    expect(r).toContain('<w:pStyle w:val="X"/>');
    expect(r).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">C &lt; D</w:t>');
    expect(paragraphText(r)).toBe('C < D');
  });

  it('translates a .docx into a new file, keeping styles, numbering, tables and footers', async () => {
    const original = await sampleDocx();
    const copy = Buffer.from(original);
    const out = await translateDocx(original, { workspaceId: randomUUID(), userId: randomUUID(), targetLanguage: 'German' });
    expect(original.equals(copy)).toBe(true); // input untouched
    expect(out.paragraphs).toBe(4);
    const zip = await JSZip.loadAsync(out.buffer);
    const doc = await zip.file('word/document.xml')!.async('string');
    expect(doc).toContain('<w:pStyle w:val="Heading1"/>');
    expect(doc).toContain('<w:numId w:val="3"/>');
    expect(doc).toContain('[German] Termination');
    expect(doc).toContain('[German] Either party may terminate on 30 days &amp; notice.');
    expect(doc).toContain('<w:tab/>');
    expect(doc).toContain('[German] Fees');
    expect(doc).toContain('Machine translation produced with AI');
    expect(await zip.file('word/footer1.xml')!.async('string')).toContain('[German] Confidential');
    expect(await zip.file('word/styles.xml')!.async('string')).toContain('Heading1');
    expect(out.text).toContain('[German] Termination');
  });
});
