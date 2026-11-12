// Phase 8 — I (Q10): Unicode PDF output, vision describer for ingest.
import { afterEach, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getImageDescriber, parseDocument, setImageDescriber } from '@edura/retrieval';
import { generatePdf } from '../src/files-p7.js';
import { createUnicodeFonts, needsUnicode, woffToSfnt } from '../src/pdf-fonts.js';
import { describeIngestImage, ingestVisionMockText, registerIngestVision, unregisterIngestVision } from '../src/ingest-vision.js';
import { setLLMForTesting } from '../src/llm/index.js';
import { MockProvider } from '../src/llm/mock.js';

const text = async (pdf: Buffer): Promise<string> => (await parseDocument(pdf, 'pdf', { ocr: false, vision: false })).text;

describe('Unicode PDF output', () => {
  it('prints Cyrillic, Greek, Hebrew, Arabic and CJK so the text can be read back', async () => {
    const md = [
      '# Договор — Σύμβαση', '',
      'Привет мир, договор между сторонами. Ελληνικά κείμενο: σύμβαση.', '',
      'שלום עולם, זהו חוזה בין הצדדים.', '',
      'هذا عقد بين الطرفين. The fee is 500 دولار.', '',
      '合同条款：双方同意以下条件。 契約書：甲と乙は次の通り合意する。 계약서: 양 당사자는 다음에 동의한다.', '',
      '| Name | Значение |', '| --- | --- |', '| Αλφα | 日本語 |',
    ].join('\n');
    const pdf = await generatePdf({ title: 'Unicode — тест', markdown: md });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const out = await text(pdf);
    expect(out).toContain('Привет мир');
    expect(out).toContain('Ελληνικά');
    expect(out).toMatch(/[֐-׿]{3,}/); // Hebrew letters
    expect(out).toMatch(/[؀-ۿ]{3,}/); // Arabic letters
    expect(out).toContain('合同条款');
    expect(out).toContain('契約書');
    expect(out).toContain('계약서');
    expect(out).toContain('日本語');
    expect(out).not.toContain('?????');
  }, 60_000);

  it('subsets the fonts so the file stays small', async () => {
    const pdf = await generatePdf({ title: 'Мини', markdown: 'Привет мир. 合同条款。 هذا عقد.' });
    expect(pdf.length).toBeLessThan(150_000);
  }, 60_000);

  it('uses the standard fonts (no embedded Noto) for text that WinAnsi can print', async () => {
    const pdf = await generatePdf({ title: 'Plain “quotes” — café', markdown: 'Résumé of the Müller agreement.' });
    expect(pdf.toString('latin1')).not.toContain('NotoSans');
    expect(await text(pdf)).toContain('Müller');
  });

  it('wraps long non-Latin text over several lines and pages', async () => {
    const para = 'Это длинный абзац договора, который должен переноситься на несколько строк. '.repeat(40);
    const cjk = '契約書は日本語で書かれており、長い段落は複数の行に折り返されます。'.repeat(30);
    const pdf = await generatePdf({ title: 'Long', markdown: `${para}\n\n${cjk}\n\n${para}\n\n${cjk}` });
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(await text(pdf)).toContain('契約書は日本語');
  }, 60_000);

  it('needsUnicode only flags characters outside WinAnsi', () => {
    expect(needsUnicode('Hello “world” – café…')).toBe(false);
    expect(needsUnicode('Привет')).toBe(true);
    expect(needsUnicode('日本')).toBe(true);
  });

  it('measures and orders right-to-left text', async () => {
    const doc = await PDFDocument.create();
    const uf = await createUnicodeFonts(doc, 'Hello مرحبا שלום');
    expect(uf.isRtl('مرحبا Hello')).toBe(true);
    expect(uf.isRtl('Hello مرحبا')).toBe(false);
    expect(uf.width('مرحبا', 12)).toBeGreaterThan(10);
    expect(uf.width('Hello مرحبا', 12)).toBeGreaterThan(uf.width('Hello', 12));
    expect(uf.embeddedCount).toBeGreaterThan(1);
  }, 30_000);

  it('converts WOFF faces to plain TrueType that fontkit opens', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const file = require.resolve('@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sfnt = woffToSfnt(require('node:fs').readFileSync(file));
    expect(sfnt.readUInt32BE(0)).toBeOneOf([0x00010000, 0x74727565, 0x4f54544f]);
    const font = (fontkit as unknown as { create(b: Buffer): { numGlyphs: number } }).create(sfnt);
    expect(font.numGlyphs).toBeGreaterThan(100);
  });
});

describe('ingest vision describer', () => {
  afterEach(() => { setLLMForTesting(null); setImageDescriber(null); delete process.env.INGEST_VISION_MOCK; delete process.env.INGEST_VISION; });

  it('registers with the retrieval layer and can be removed', () => {
    registerIngestVision();
    expect(getImageDescriber()).toBe(describeIngestImage);
    unregisterIngestVision();
    expect(getImageDescriber()).toBeNull();
  });

  it('does nothing with the mock model unless a test opts in (no canned text in real indexes)', async () => {
    setLLMForTesting(new MockProvider());
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    expect(await describeIngestImage({ image: png, mimeType: 'image/png', mode: 'describe', fileName: 'a.png', workspaceId: '00000000-0000-0000-0000-000000000001' })).toBeNull();
  });

  it('sends the image to the vision model and returns its description (deterministic mock when opted in)', async () => {
    process.env.INGEST_VISION_MOCK = '1';
    setLLMForTesting(new MockProvider());
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const out = await describeIngestImage({ image: png, mimeType: 'image/png', mode: 'describe', fileName: 'chart.png', page: 3, workspaceId: null });
    expect(out).toBeNull(); // no workspace: nothing is sent
    const seen: Array<{ content: unknown }> = [];
    setLLMForTesting({
      name: 'mock',
      async chat(req) {
        seen.push(...req.messages as Array<{ content: unknown }>);
        return { content: [], text: ingestVisionMockText({ mode: 'describe', fileName: 'chart.png', page: 3 }), toolUses: [], stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, model: 'mock' };
      },
    });
    const { setUsageSinkForTesting } = await import('../src/llm/index.js');
    setUsageSinkForTesting(async () => undefined);
    try {
      const d = await describeIngestImage({ image: png, mimeType: 'image/png', mode: 'describe', fileName: 'chart.png', page: 3, workspaceId: '00000000-0000-0000-0000-000000000001' });
      expect(d).toContain('Image of chart.png page 3');
      const content = seen[0]!.content as Array<{ type: string }>;
      expect(content.map((c) => c.type)).toEqual(['image', 'text']);
      process.env.INGEST_VISION = '0';
      expect(await describeIngestImage({ image: png, mimeType: 'image/png', mode: 'describe', fileName: 'x.png', workspaceId: '00000000-0000-0000-0000-000000000001' })).toBeNull();
    } finally { setUsageSinkForTesting(null); }
  });
});
