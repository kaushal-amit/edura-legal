// Phase 8 — I (Q10): Unicode text in generated PDFs. Embeds subsets of the Noto Sans family (SIL OFL 1.1, from the
// @fontsource/noto-sans* npm packages; nothing is downloaded) with @pdf-lib/fontkit, so Latin, Cyrillic, Greek,
// Vietnamese, Devanagari, Arabic, Hebrew and Chinese/Japanese/Korean text prints correctly. Each Unicode-range slice
// the text needs is embedded once, subset to the glyphs used. Right-to-left text is reordered with bidi-js and shaped
// by fontkit.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import fontkit from '@pdf-lib/fontkit';
import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';

/** Families in lookup order. CJK families are reordered per document (kana -> Japanese, hangul -> Korean). */
const BASE_FAMILIES = ['noto-sans', 'noto-sans-arabic', 'noto-sans-hebrew'] as const;
const CJK_FAMILIES = ['noto-sans-sc', 'noto-sans-jp', 'noto-sans-kr'] as const;

interface Slice { file: string; family: string; ranges: Array<[number, number]> }

const packageDirs = new Map<string, string | null>();
function packageDir(family: string): string | null {
  if (packageDirs.has(family)) return packageDirs.get(family)!;
  let dir: string | null = null;
  try {
    dir = dirname(require.resolve(`@fontsource/${family}/package.json`));
  } catch { dir = null; }
  packageDirs.set(family, dir);
  return dir;
}

const sliceCache = new Map<string, Slice[]>();
/** The @font-face slices (file + unicode ranges) of a family at weight 400 or 700, read from the package's own CSS. */
function slicesOf(family: string, weight: 400 | 700): Slice[] {
  const key = `${family}:${weight}`;
  const hit = sliceCache.get(key);
  if (hit) return hit;
  const dir = packageDir(family);
  const out: Slice[] = [];
  if (family === 'noto-sans-arabic') {
    // The @fontsource Arabic slices drop the contextual glyph forms, so Arabic joins wrongly. The full TrueType faces
    // from @expo-google-fonts/noto-sans-arabic (SIL OFL 1.1) shape correctly.
    try {
      const pkg = dirname(require.resolve('@expo-google-fonts/noto-sans-arabic/package.json'));
      const name = weight === 700 ? '700Bold/NotoSansArabic_700Bold.ttf' : '400Regular/NotoSansArabic_400Regular.ttf';
      if (existsSync(join(pkg, name))) {
        out.push({ file: join(pkg, name), family, ranges: [[0x600, 0x6ff], [0x750, 0x77f], [0x870, 0x8ff], [0xfb50, 0xfdff], [0xfe70, 0xfeff], [0x200c, 0x200c]] });
        sliceCache.set(key, out);
        return out;
      }
    } catch { /* fall back to the fontsource slices */ }
  }
  const cssPath = dir ? join(dir, `${weight}.css`) : '';
  if (dir && existsSync(cssPath)) {
    const css = readFileSync(cssPath, 'utf8');
    for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
      // WOFF (not WOFF2): fontkit's subsetter breaks on glyphs decoded from WOFF2 and would hang the save.
      const file = /url\(\.\/files\/([^)]+\.woff)\)/.exec(block)?.[1];
      const range = /unicode-range:\s*([^;]+);/.exec(block)?.[1];
      if (!file || !range) continue;
      const ranges: Array<[number, number]> = range.split(',').map((r) => r.trim().replace(/^U\+/i, '')).map((r) => {
        const [a, b] = r.split('-');
        return [parseInt(a, 16), parseInt(b ?? a, 16)] as [number, number];
      });
      out.push({ file: join(dir, 'files', file), family, ranges });
    }
  }
  sliceCache.set(key, out);
  return out;
}

const inRanges = (cp: number, ranges: Array<[number, number]>) => ranges.some(([a, b]) => cp >= a && cp <= b);

/** Builds a character-class regex from code point ranges (keeps this file free of invisible characters). */
const cls = (ranges: Array<[number, number]>, negate = false): RegExp =>
  new RegExp('[' + (negate ? '^' : '') + ranges.map(([x, y]) => (x === y ? esc(x) : esc(x) + '-' + esc(y))).join('') + ']', 'u');
const esc = (cp: number): string => '\\u{' + cp.toString(16) + '}';

/** What the standard PDF fonts (WinAnsi) can print: ASCII, Latin-1 and the common typographic punctuation. */
const WIN_ANSI = cls([[0x0a, 0x0a], [0x0d, 0x0d], [0x09, 0x09], [0x20, 0x7e], [0xa1, 0xff], [0x2018, 0x201e], [0x2032, 0x2033], [0x2013, 0x2014], [0x2026, 0x2026], [0x2022, 0x2022]], true);
/** True when any character is outside what the standard PDF fonts (WinAnsi) can print. */
export function needsUnicode(text: string): boolean {
  return WIN_ANSI.test(text);
}

const RTL = cls([[0x0590, 0x08ff], [0xfb1d, 0xfdff], [0xfe70, 0xfeff]]);
const KANA = cls([[0x3040, 0x30ff]]);
const HANGUL = cls([[0x1100, 0x11ff], [0x3130, 0x318f], [0xac00, 0xd7af]]);
const SPACES = cls([[0xa0, 0xa0], [0x2000, 0x200a], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000]]);
const INVISIBLE = cls([[0x200b, 0x200b], [0x2060, 0x2060], [0xfeff, 0xfeff], [0xad, 0xad], [0x0d, 0x0d]]);
const CONTROLS = cls([[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f]]);

/** Characters to print as a space, and characters to drop. */
function normalise(text: string): string {
  return text
    .split(String.fromCharCode(9)).join('    ')
    .replace(new RegExp(SPACES.source, 'gu'), ' ')
    .replace(new RegExp(INVISIBLE.source, 'gu'), '')
    .replace(new RegExp(CONTROLS.source, 'gu'), '');
}

export interface UnicodeFonts {
  /** Width of `text` (one line, any scripts) at `size` points. */
  width(text: string, size: number, bold?: boolean): number;
  /** Draws one line at (x, y) with its left edge at x. Handles mixed fonts and right-to-left reordering. */
  draw(page: PDFPage, text: string, o: { x: number; y: number; size: number; bold?: boolean; color?: [number, number, number] }): void;
  /** True when the first strong character of the text is right-to-left (the line should be right-aligned). */
  isRtl(text: string): boolean;
  normalise(text: string): string;
  /** Number of font slices embedded so far (tests). */
  readonly embeddedCount: number;
}

type Run = { text: string; font: PDFFont };

export async function createUnicodeFonts(doc: PDFDocument, sample: string): Promise<UnicodeFonts> {
  doc.registerFontkit(fontkit);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const bidiMod = require('bidi-js') as { default?: () => any } | (() => any);
  const bidi = ((bidiMod as { default?: () => any }).default ?? (bidiMod as () => any))();

  const cjkOrder = KANA.test(sample) ? ['noto-sans-jp', 'noto-sans-sc', 'noto-sans-kr']
    : HANGUL.test(sample) ? ['noto-sans-kr', 'noto-sans-sc', 'noto-sans-jp'] : [...CJK_FAMILIES];
  const order = [...BASE_FAMILIES, ...cjkOrder];

  const embedded = new Map<string, Promise<{ font: PDFFont; chars: Set<number> }>>();
  const loadSlice = (file: string) => {
    let p = embedded.get(file);
    if (!p) {
      p = (async () => {
        // WOFF is unpacked to plain TrueType first: fontkit's subsetter fails on WOFF-decoded glyphs. Whole-face embedding
        // (subset false) mis-renders some scripts in viewers, so every face is subset.
        const font = await doc.embedFont(woffToSfnt(readFileSync(file)), { subset: true });
        return { font, chars: new Set(font.getCharacterSet()) };
      })();
      embedded.set(file, p);
    }
    return p;
  };

  // Resolve every code point of the sample up front (embedding is async, drawing is not).
  const resolved = new Map<string, PDFFont | null>(); // `${bold}:${cp}`
  const needed = new Set<number>();
  for (const ch of normalise(sample)) { const cp = ch.codePointAt(0)!; if (cp >= 0x20 && cp !== 0x0a) needed.add(cp); }
  needed.add(0x20); needed.add(0x3f); // space and "?"
  const resolve = async (cp: number, bold: boolean): Promise<PDFFont | null> => {
    const key = `${bold ? 1 : 0}:${cp}`;
    if (resolved.has(key)) return resolved.get(key)!;
    let found: PDFFont | null = null;
    for (const family of order) {
      for (const weight of (bold ? [700, 400] : [400]) as Array<400 | 700>) {
        const slice = slicesOf(family, weight).find((s) => inRanges(cp, s.ranges));
        if (!slice) continue;
        const { font, chars } = await loadSlice(slice.file);
        if (chars.has(cp)) { found = font; break; }
      }
      if (found) break;
    }
    resolved.set(key, found);
    return found;
  };
  const sampleChars = [...needed];
  for (const cp of sampleChars) { await resolve(cp, false); await resolve(cp, true); }
  const fallback = resolved.get('0:63') ?? resolved.get('0:32');
  if (!fallback) throw new Error('No Unicode font is available: install @fontsource/noto-sans.');

  const fontFor = (cp: number, bold: boolean): PDFFont => resolved.get(`${bold ? 1 : 0}:${cp}`) ?? resolved.get(`0:${cp}`) ?? fallback;
  const widthCache = new Map<string, number>();

  /** Splits a string into runs that share one font. */
  const runsOf = (text: string, bold: boolean): Run[] => {
    const runs: Run[] = [];
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      const font = fontFor(cp, bold);
      const last = runs[runs.length - 1];
      if (last && last.font === font) last.text += ch; else runs.push({ text: ch, font });
    }
    return runs;
  };

  /** Visual (left-to-right) order of a line's directional segments, each as logical text + its direction. */
  const visualSegments = (text: string): Array<{ text: string; rtl: boolean }> => {
    if (!RTL.test(text)) return [{ text, rtl: false }];
    const levels = bidi.getEmbeddingLevels(text, undefined);
    const lv: Uint8Array = levels.levels;
    // Split into maximal runs of equal embedding level (in logical order), then reorder runs visually.
    const segs: Array<{ text: string; level: number }> = [];
    let start = 0;
    for (let i = 1; i <= text.length; i++) {
      if (i === text.length || lv[i] !== lv[start]) { segs.push({ text: text.slice(start, i), level: lv[start] }); start = i; }
    }
    const base = levels.paragraphs?.[0]?.level ?? 0;
    // Reverse runs per level from the highest down to the lowest odd level (UAX #9 rule L2).
    const max = Math.max(...segs.map((s) => s.level));
    const minOdd = Math.min(...segs.map((s) => s.level).filter((l) => l % 2 === 1), Infinity);
    for (let l = max; l >= minOdd && l >= 1; l--) {
      for (let i = 0; i < segs.length;) {
        if (segs[i].level >= l) {
          let j = i; while (j < segs.length && segs[j].level >= l) j++;
          const part = segs.slice(i, j).reverse();
          segs.splice(i, j - i, ...part);
          i = j;
        } else i++;
      }
    }
    void base;
    return segs.map((s) => ({ text: s.text, rtl: s.level % 2 === 1 }));
  };

  const widthOf = (font: PDFFont, text: string, size: number): number => {
    const key = `${(font as unknown as { name: string }).name}|${size}|${text}`;
    let w = widthCache.get(key);
    if (w === undefined) { w = font.widthOfTextAtSize(text, size); if (widthCache.size < 5000) widthCache.set(key, w); }
    return w;
  };

  return {
    normalise,
    get embeddedCount() { return embedded.size; },
    isRtl(text: string) {
      const strong = /[\p{L}]/u.exec(text)?.[0];
      return !!strong && RTL.test(strong);
    },
    width(text, size, bold = false) {
      let total = 0;
      for (const seg of visualSegments(text)) for (const r of runsOf(seg.text, bold)) total += widthOf(r.font, r.text, size);
      return total;
    },
    draw(page, text, o) {
      let x = o.x;
      const color = rgb(...(o.color ?? [0.1, 0.1, 0.1]));
      for (const seg of visualSegments(text)) {
        const segRuns = runsOf(seg.text, !!o.bold);
        // A right-to-left segment is drawn from its last run to its first (each run is shaped right-to-left by fontkit).
        for (const r of seg.rtl ? segRuns.reverse() : segRuns) {
          if (!r.text) continue;
          // fontkit shapes right-to-left scripts into visual order itself, so a segment is passed in logical order.
          page.drawText(r.text, { x, y: o.y, size: o.size, font: r.font, color });
          x += widthOf(r.font, r.text, o.size);
        }
      }
    },
  };
}

/** Thrown when fontkit's subsetter fails while the PDF is saved (it throws from a timer, so it needs a guard). */
export class FontSubsetError extends Error {}

/**
 * Saves a document that embeds subset fonts. fontkit runs the subsetter on a timer, so a failure on an unusual glyph is
 * an uncaught exception that would crash the process and leave save() pending forever. This catches it (only errors
 * that come from fontkit), times out after 30 seconds, and reports a FontSubsetError so the caller can retry without
 * subsetting.
 */
export function saveWithFontGuard(doc: PDFDocument): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); process.removeListener('uncaughtException', onError); fn(); };
    const onError = (e: Error) => {
      if (/fontkit/i.test(String(e?.stack ?? ''))) done(() => reject(new FontSubsetError(String(e?.message ?? e))));
      else { process.removeListener('uncaughtException', onError); setImmediate(() => { throw e; }); }
    };
    const timer = setTimeout(() => done(() => reject(new FontSubsetError('PDF font subsetting timed out'))), 30_000);
    process.on('uncaughtException', onError);
    doc.save().then((b) => done(() => resolve(b)), (e) => done(() => reject(e)));
  });
}

/** Converts WOFF 1.0 to a plain TrueType/OpenType (sfnt) file by inflating its tables. */
export function woffToSfnt(woff: Buffer): Buffer {
  if (woff.toString('latin1', 0, 4) !== 'wOFF') return woff; // already sfnt
  const flavor = woff.readUInt32BE(4);
  const n = woff.readUInt16BE(12);
  const tables: Array<{ tag: string; data: Buffer; checksum: number }> = [];
  for (let i = 0; i < n; i++) {
    const o = 44 + i * 20;
    const offset = woff.readUInt32BE(o + 4); const comp = woff.readUInt32BE(o + 8); const orig = woff.readUInt32BE(o + 12);
    const raw = woff.subarray(offset, offset + comp);
    tables.push({ tag: woff.toString('latin1', o, o + 4), data: comp < orig ? inflateSync(raw) : Buffer.from(raw), checksum: woff.readUInt32BE(o + 16) });
  }
  const pow = 2 ** Math.floor(Math.log2(n));
  const headerLen = 12 + n * 16;
  let total = headerLen;
  for (const t of tables) total += (t.data.length + 3) & ~3;
  const out = Buffer.alloc(total);
  out.writeUInt32BE(flavor, 0); out.writeUInt16BE(n, 4); out.writeUInt16BE(pow * 16, 6);
  out.writeUInt16BE(Math.log2(pow), 8); out.writeUInt16BE(n * 16 - pow * 16, 10);
  let pos = headerLen;
  tables.forEach((t, i) => {
    const o = 12 + i * 16;
    out.write(t.tag, o, 'latin1'); out.writeUInt32BE(t.checksum >>> 0, o + 4); out.writeUInt32BE(pos, o + 8); out.writeUInt32BE(t.data.length, o + 12);
    t.data.copy(out, pos);
    pos += (t.data.length + 3) & ~3;
  });
  return out;
}
