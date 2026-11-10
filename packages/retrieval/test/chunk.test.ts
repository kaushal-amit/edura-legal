import { describe, expect, it } from 'vitest';
import { chunkText, detectHeading } from '../src/chunk.js';
import { joinPages } from '../src/parse.js';

describe('detectHeading', () => {
  it('detects articles, sections, numbered clauses, markdown and caps headings', () => {
    expect(detectHeading('ARTICLE IV - PAYMENT TERMS')).toEqual({ level: 1, label: 'ARTICLE IV PAYMENT TERMS' });
    expect(detectHeading('Section 5. Confidentiality')?.label).toBe('Section 5 Confidentiality');
    expect(detectHeading('Section 5.2 Exceptions')?.level).toBe(3);
    expect(detectHeading('12.3 Change of Control. Upon any change of control the Customer may terminate.')).toEqual({
      level: 3, label: '12.3 Change of Control',
    });
    expect(detectHeading('1. Definitions')).toEqual({ level: 2, label: '1 Definitions' });
    expect(detectHeading('## Governing Law')).toEqual({ level: 2, label: 'Governing Law' });
    expect(detectHeading('CONFIDENTIALITY')).toEqual({ level: 2, label: 'CONFIDENTIALITY' });
    expect(detectHeading('Schedule 2 - Service Levels')?.level).toBe(1);
  });

  it('ignores ordinary prose and numbers', () => {
    expect(detectHeading('The parties agree as follows.')).toBeNull();
    expect(detectHeading('2024 Revenue grew strongly')).toBeNull();
    expect(detectHeading('3 apples were sold')).toBeNull();
    expect(detectHeading('')).toBeNull();
  });
});

function contract(): string {
  const para = (n: number) =>
    `This is sentence ${n} of the clause, describing obligations of the Supplier and the Customer in reasonable detail. `.repeat(6);
  return [
    'MASTER SERVICES AGREEMENT',
    '',
    'ARTICLE I DEFINITIONS',
    '',
    '1.1 Affiliate. ' + para(1),
    '',
    '1.2 Confidential Information. ' + para(2),
    '',
    'ARTICLE XII TERMINATION',
    '',
    '12.3 Change of Control. Upon a change of control the Customer may terminate this Agreement on notice.',
    '',
    para(3),
    '',
    para(4),
  ].join('\n');
}

describe('chunkText', () => {
  it('produces chunks whose text equals the source slice, in order', () => {
    const text = contract();
    const chunks = chunkText(text, [], { targetTokens: 120, overlapTokens: 20 });
    expect(chunks.length).toBeGreaterThan(2);
    chunks.forEach((c, i) => {
      expect(c.ordinal).toBe(i);
      expect(c.text).toBe(text.slice(c.charStart, c.charEnd));
      expect(c.text).toBe(c.text.trim());
      expect(c.tokenCount).toBeLessThanOrEqual(120 + 20 + 5);
      if (i > 0) expect(c.charStart).toBeGreaterThan(chunks[i - 1].charStart);
      expect(c.page).toBeNull();
    });
  });

  it('fills section with the heading path', () => {
    const chunks = chunkText(contract(), [], { targetTokens: 120, overlapTokens: 20 });
    const coc = chunks.find((c) => c.text.includes('12.3 Change of Control'));
    expect(coc).toBeDefined();
    expect(coc!.section).toBe('ARTICLE XII TERMINATION > 12.3 Change of Control');
    const conf = chunks.find((c) => c.text.includes('1.2 Confidential Information'));
    expect(conf!.section).toContain('ARTICLE I DEFINITIONS');
  });

  it('starts a new chunk at section headings (no cross-article mixing)', () => {
    const chunks = chunkText(contract(), [], { targetTokens: 500, overlapTokens: 60 });
    const art12 = chunks.findIndex((c) => c.text.startsWith('ARTICLE XII'));
    expect(art12).toBeGreaterThan(0);
    expect(chunks[art12 - 1].text).not.toContain('ARTICLE XII');
  });

  it('overlaps consecutive chunks inside a long section', () => {
    const long = 'Lorem ipsum dolor sit amet consectetur. '.repeat(300);
    const chunks = chunkText(long, [], { targetTokens: 200, overlapTokens: 40 });
    expect(chunks.length).toBeGreaterThan(3);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].charStart).toBeLessThan(chunks[i - 1].charEnd);
      expect(chunks[i - 1].charEnd - chunks[i].charStart).toBeLessThanOrEqual(40 * 4);
    }
    expect(chunks[chunks.length - 1].charEnd).toBe(long.trimEnd().length);
  });

  it('assigns page numbers from page ranges', () => {
    const { text, pages } = joinPages([
      'Page one text. '.repeat(80),
      'Page two text. '.repeat(80),
      'Page three text. '.repeat(80),
    ]);
    const chunks = chunkText(text, pages, { targetTokens: 150, overlapTokens: 0 });
    for (const c of chunks) {
      const p = pages.find((pg) => c.charStart >= pg.charStart && c.charStart < pg.charEnd)!;
      expect(c.page).toBe(p.page);
    }
    expect(new Set(chunks.map((c) => c.page))).toEqual(new Set([1, 2, 3]));
  });

  it('handles empty text', () => {
    expect(chunkText('', [])).toEqual([]);
    expect(chunkText('   \n\n  ', [])).toEqual([]);
  });
});
