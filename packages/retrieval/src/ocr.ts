// Phase 8 — I: OCR engine. Tesseract (tesseract.js) with language data from npm packages (@tesseract.js-data/*), never
// downloaded at run time, so OCR works offline / air-gapped (the data ships with `pnpm install` and is unpacked once into
// EDURA_TESSDATA_DIR or the OS temp dir). Automatic re-detection after page one covers en/de/fr/es only; Italian and
// Portuguese are used when the file or workspace language says so. English, German, French, Spanish, Italian and Portuguese are supported; the language comes from the caller
// (workspace or file language) and is double-checked against the first page's recognised text.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { OCR_LANGUAGES, detectLanguage, type OcrLanguage } from '@edura/shared';


export function isOcrLanguage(l: unknown): l is OcrLanguage {
  return typeof l === 'string' && Object.prototype.hasOwnProperty.call(OCR_LANGUAGES, l);
}

/** Directory with the unpacked `<code>.traineddata` files (language data from the npm packages). Memoised. */
const prepared = new Map<string, string>();
export function tessdataDir(codes: string[]): string {
  const dir = process.env.EDURA_TESSDATA_DIR || join(tmpdir(), 'edura-tessdata');
  mkdirSync(dir, { recursive: true });
  for (const code of codes) {
    const target = join(dir, `${code}.traineddata`);
    if (prepared.get(target) === dir && existsSync(target)) continue;
    if (!existsSync(target)) {
      const pkgJson = require.resolve(`@tesseract.js-data/${code}/package.json`);
      const base = pkgJson.replace(/package\.json$/, '');
      const best = join(base, '4.0.0_best_int', `${code}.traineddata.gz`);
      const std = join(base, '4.0.0', `${code}.traineddata.gz`);
      const src = existsSync(best) ? best : std;
      writeFileSync(target, gunzipSync(readFileSync(src)));
    }
    prepared.set(target, dir);
  }
  return dir;
}

/** The Tesseract language codes for the requested languages (English is always included as a fallback). */
export function tesseractCodes(langs: OcrLanguage[] | undefined): string[] {
  const set = new Set<string>();
  for (const l of langs ?? []) if (isOcrLanguage(l)) set.add(OCR_LANGUAGES[l]);
  if (!set.size) set.add('eng');
  return [...set];
}

export interface OcrPageResult { text: string; confidence: number }

export interface OcrSession {
  /** Recognises one page image. The language set may change after the first page (see `autoLanguage`). */
  recognize(image: Buffer): Promise<OcrPageResult>;
  readonly languages: OcrLanguage[];
  /** Notes about language handling (e.g. a fallback to English). */
  readonly notes: string[];
  close(): Promise<void>;
}

/**
 * Opens an OCR worker. With `autoLanguage` (default), the first recognised page is language-detected, and when it
 * is clearly another supported language than the one asked for, the worker is re-created for that language and the
 * first page is read again. Aborting terminates the worker.
 */
export async function openOcr(opts: { languages?: OcrLanguage[]; signal?: AbortSignal; autoLanguage?: boolean } = {}): Promise<OcrSession> {
  const tess: any = await import('tesseract.js');
  const createWorker = tess.createWorker ?? tess.default?.createWorker;
  let langs: OcrLanguage[] = (opts.languages ?? []).filter(isOcrLanguage);
  if (!langs.length) langs = ['en'];
  const notes: string[] = [];
  let worker: any = null;
  let firstDone = false;

  const spawn = async (l: OcrLanguage[]) => {
    await worker?.terminate?.().catch?.(() => undefined);
    worker = null;
    if (opts.signal?.aborted) throw new Error('aborted');
    const codes = tesseractCodes(l);
    const dir = tessdataDir(codes);
    worker = await createWorker(codes.join('+'), 1, { cachePath: dir, cacheMethod: 'readOnly', gzip: false, langPath: dir });
  };
  const onAbort = () => { void worker?.terminate?.().catch?.(() => undefined); };
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const session: OcrSession = {
    get languages() { return langs; },
    notes,
    async recognize(image: Buffer): Promise<OcrPageResult> {
      if (opts.signal?.aborted) throw new Error('aborted');
      if (!worker) await spawn(langs);
      let { data } = await worker.recognize(image);
      if (!firstDone) {
        firstDone = true;
        if (opts.autoLanguage !== false) {
          const det = detectLanguage(data?.text ?? '');
          if (det && isOcrLanguage(det) && !langs.includes(det) && langs.length === 1) {
            notes.push(`Recognised the text as ${det} and re-read the pages in that language (the workspace default was ${langs[0]}).`);
            langs = [det];
            await spawn(langs);
            ({ data } = await worker.recognize(image));
          }
        }
      }
      return { text: String(data?.text ?? ''), confidence: Number(data?.confidence ?? 0) };
    },
    async close() {
      opts.signal?.removeEventListener('abort', onAbort);
      await worker?.terminate?.().catch?.(() => undefined);
      worker = null;
    },
  };
  return session;
}
