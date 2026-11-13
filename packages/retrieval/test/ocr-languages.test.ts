// OCR language list and data (no network: traineddata ships in the @tesseract.js-data/* npm packages).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OCR_LANGUAGES } from '@edura/shared';
import { isOcrLanguage, tessdataDir, tesseractCodes } from '../src/ocr.js';

describe('OCR languages', () => {
  it('includes Italian and Portuguese', () => {
    expect(OCR_LANGUAGES.it).toBe('ita');
    expect(OCR_LANGUAGES.pt).toBe('por');
    expect(Object.keys(OCR_LANGUAGES).sort()).toEqual(['de', 'en', 'es', 'fr', 'it', 'pt']);
    expect(isOcrLanguage('it')).toBe(true);
    expect(isOcrLanguage('pt')).toBe(true);
    expect(isOcrLanguage('nl')).toBe(false);
  });
  it('maps languages to Tesseract codes and falls back to English', () => {
    expect(tesseractCodes(['it'])).toEqual(['ita']);
    expect(tesseractCodes(['pt', 'it'])).toEqual(['por', 'ita']);
    expect(tesseractCodes(undefined)).toEqual(['eng']);
    expect(tesseractCodes([])).toEqual(['eng']);
    expect(tesseractCodes(['xx' as never])).toEqual(['eng']);
  });
  it('unpacks local traineddata for ita and por without downloading', () => {
    const prev = process.env.EDURA_TESSDATA_DIR;
    const dir = mkdtempSync(join(tmpdir(), 'edura-tess-'));
    process.env.EDURA_TESSDATA_DIR = dir;
    try {
      expect(tessdataDir(['ita', 'por'])).toBe(dir);
      for (const c of ['ita', 'por']) {
        const f = join(dir, `${c}.traineddata`);
        expect(existsSync(f)).toBe(true);
        expect(readFileSync(f).length).toBeGreaterThan(100_000);
      }
    } finally { if (prev === undefined) delete process.env.EDURA_TESSDATA_DIR; else process.env.EDURA_TESSDATA_DIR = prev; }
  });
});
