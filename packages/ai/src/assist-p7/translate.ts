import JSZip from 'jszip';
import { TRANSLATION_NOTICE } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { loadSettings } from '../context.js';

/**
 * A7 — Claude-based translation. Text is translated in paragraph batches (structured JSON so paragraph
 * boundaries survive); a .docx is translated paragraph by paragraph and rebuilt in place, so styles,
 * numbering, tables, headers and footers are kept. The output is always a new document carrying a visible
 * machine-translation notice: legal text is never translated silently.
 */

export const TRANSLATE_SYSTEM = `You are a professional legal translator.
Translate each input item into the target language faithfully and completely:
- keep the legal meaning exact; never summarise, soften, add or omit obligations, conditions, numbers, dates or amounts;
- keep clause numbers, defined terms (translate them consistently and keep their capitalisation), cross-references, party names and citations;
- keep inline punctuation and list markers; do not add commentary or translator notes;
- if an item is already in the target language, or is a code, number or name that should not be translated, return it unchanged.
Return JSON {"translations": [...]} with exactly one string per input item, in the same order.`;

const BATCH_ITEMS = 40;
const BATCH_CHARS = 8000;

export interface TranslateCtx { workspaceId: string; userId: string; targetLanguage: string; sourceLanguage?: string | null; signal?: AbortSignal }

function batches(items: string[]): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  let chars = 0;
  items.forEach((t, i) => {
    if (cur.length && (cur.length >= BATCH_ITEMS || chars + t.length > BATCH_CHARS)) { out.push(cur); cur = []; chars = 0; }
    cur.push(i);
    chars += t.length;
  });
  if (cur.length) out.push(cur);
  return out;
}

/** Deterministic mock translation (no model key): tags each item with the language. */
export function mockTranslation(text: string, target: string): string {
  return text.trim() ? `[${target}] ${text}` : text;
}

async function translateBatch(items: string[], ctx: TranslateCtx, model: string): Promise<string[]> {
  const payload = JSON.stringify({ items });
  const res = await callLLM({
    task: 'draft', tier: 'standard', model, system: TRANSLATE_SYSTEM,
    messages: [{
      role: 'user',
      content: `Target language: ${ctx.targetLanguage}${ctx.sourceLanguage ? `\nSource language: ${ctx.sourceLanguage}` : ''}\n\n<items>\n${payload}\n</items>`,
    }],
    maxTokens: 16_000,
    jsonSchema: {
      type: 'object', additionalProperties: false, required: ['translations'],
      properties: { translations: { type: 'array', items: { type: 'string' } } },
    },
    signal: ctx.signal,
    mock: { reply: { translations: items.map((t) => mockTranslation(t, ctx.targetLanguage)) } },
  }, { workspaceId: ctx.workspaceId, userId: ctx.userId, feature: 'translate' });
  const parsed = extractJson<{ translations?: unknown }>(res.text);
  const list = Array.isArray(parsed?.translations) ? parsed!.translations.map((x) => String(x ?? '')) : null;
  if (list && list.length === items.length) return list;
  // The model merged or split items: translate one at a time so paragraph boundaries stay exact.
  if (items.length === 1) return [list?.join(' ') ?? res.text.trim()];
  const out: string[] = [];
  for (const it of items) out.push((await translateBatch([it], ctx, model))[0]!);
  return out;
}

/** Translate a list of paragraphs; empty items are passed through untouched. */
export async function translateParagraphs(paragraphs: string[], ctx: TranslateCtx): Promise<string[]> {
  const settings = await loadSettings(ctx.workspaceId).catch(() => null);
  const model = modelFor('standard', settings?.allowedModelTiers);
  const idx = paragraphs.map((p, i) => (p.trim() ? i : -1)).filter((i) => i >= 0);
  const work = idx.map((i) => paragraphs[i]!);
  const out = [...paragraphs];
  for (const group of batches(work)) {
    const translated = await translateBatch(group.map((g) => work[g]!), ctx, model);
    group.forEach((g, k) => { out[idx[g]!] = translated[k] ?? work[g]!; });
  }
  return out;
}

/** Translate plain text, keeping its paragraph structure. */
export async function translateText(text: string, ctx: TranslateCtx): Promise<{ text: string; paragraphs: number }> {
  const parts = text.replace(/\r\n/g, '\n').split(/(\n\s*\n)/);
  const paras = parts.filter((_, i) => i % 2 === 0);
  const translated = await translateParagraphs(paras, ctx);
  let k = 0;
  const joined = parts.map((p, i) => (i % 2 === 0 ? translated[k++]! : p)).join('');
  return { text: joined, paragraphs: paras.filter((p) => p.trim()).length };
}

// ───────────────────────── .docx paragraph translation ─────────────────────────

const PART_RE = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;
/** Innermost paragraphs only (a paragraph that contains no nested <w:p>, e.g. inside text boxes). */
const PARA_RE = /<w:p\b[^>]*>(?:(?!<w:p\b)[\s\S])*?<\/w:p>/g;
const T_RE = /<w:t(?=[\s>\/])([^>]*?)(\/?)>(?:([\s\S]*?)<\/w:t>)?/g;

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Visible text of a paragraph's <w:t> runs (tracked deletions are w:delText and are not included). */
export function paragraphText(xml: string): string {
  let out = '';
  for (const m of xml.matchAll(T_RE)) if (m[2] !== '/') out += decode(m[3] ?? '');
  return out;
}

/**
 * Put translated text back into a paragraph: the first text run receives the translation (keeping its run
 * properties and the paragraph's style / numbering); later text runs are emptied. Non-text runs (tabs,
 * breaks, fields, drawings) are untouched.
 */
export function replaceParagraphText(xml: string, translated: string): string {
  let first = true;
  return xml.replace(T_RE, (whole, attrs: string, selfClose: string) => {
    if (selfClose === '/') return whole;
    const cleanAttrs = attrs.replace(/\s*xml:space="[^"]*"/, '');
    if (first) {
      first = false;
      return `<w:t${cleanAttrs} xml:space="preserve">${encode(translated)}</w:t>`;
    }
    return `<w:t${cleanAttrs}></w:t>`;
  });
}

function noticeParagraph(targetLanguage: string): string {
  const text = `${TRANSLATION_NOTICE} (Target language: ${targetLanguage}.)`;
  return `<w:p><w:pPr><w:spacing w:after="240"/></w:pPr><w:r><w:rPr><w:i/><w:color w:val="9A3412"/></w:rPr><w:t xml:space="preserve">${encode(text)}</w:t></w:r></w:p>`;
}

/** Translate a .docx: returns a NEW file (the input buffer is not modified). */
export async function translateDocx(buffer: Buffer, ctx: TranslateCtx): Promise<{ buffer: Buffer; paragraphs: number; text: string }> {
  const zip = await JSZip.loadAsync(buffer);
  const parts = Object.keys(zip.files).filter((n) => PART_RE.test(n)).sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
  if (!parts.includes('word/document.xml')) throw new Error('This file is not a Word document (word/document.xml is missing).');
  const xmls = new Map<string, string>();
  const refs: { part: string; start: number; end: number; text: string }[] = [];
  for (const part of parts) {
    const xml = await zip.file(part)!.async('string');
    xmls.set(part, xml);
    for (const m of xml.matchAll(PARA_RE)) {
      const text = paragraphText(m[0]);
      if (text.trim()) refs.push({ part, start: m.index!, end: m.index! + m[0].length, text });
    }
  }
  const translated = await translateParagraphs(refs.map((r) => r.text), ctx);
  for (const part of parts) {
    let xml = xmls.get(part)!;
    const mine = refs.map((r, i) => ({ ...r, i })).filter((r) => r.part === part).sort((a, b) => b.start - a.start);
    for (const r of mine) xml = xml.slice(0, r.start) + replaceParagraphText(xml.slice(r.start, r.end), translated[r.i]!) + xml.slice(r.end);
    if (part === 'word/document.xml') xml = xml.replace(/<w:body(?=[\s>])[^>]*>/, (b) => b + noticeParagraph(ctx.targetLanguage));
    zip.file(part, xml);
  }
  const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const docRefs = refs.map((r, i) => ({ r, i })).filter((x) => x.r.part === 'word/document.xml');
  return { buffer: out, paragraphs: refs.length, text: docRefs.map((x) => translated[x.i]).join('\n\n') };
}
