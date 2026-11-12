import { eq, files, getDb } from '@edura/db';
import { getFileChunks } from '@edura/retrieval';
import { loadSettings } from './context.js';
import { extractJson } from './json.js';
import { callLLM } from './llm/index.js';
import { mockTitle } from './llm/mock.js';
import { IMPROVE_SYSTEM, SUMMARY_SYSTEM, TITLE_SYSTEM } from './prompts.js';
import { modelFor } from './routing.js';

export async function improvePrompt(workspaceId: string, text: string): Promise<string> {
  const settings = await loadSettings(workspaceId).catch(() => null);
  const res = await callLLM({
    task: 'improve', tier: 'fast', model: modelFor('fast', settings?.allowedModelTiers), system: IMPROVE_SYSTEM,
    messages: [{ role: 'user', content: `<prompt>\n${text}\n</prompt>` }], maxTokens: 2000, mock: { query: text },
  }, { workspaceId, feature: 'improve' });
  return res.text.trim().replace(/^<prompt>\s*|\s*<\/prompt>$/g, '') || text;
}

/** A model title tidied for display: one line, no quotes, labels or trailing punctuation; falls back to the message. */
export function cleanTitle(raw: unknown, firstMessage: string): string {
  const t = String(raw ?? '').split('\n')[0]!
    .replace(/^\s*(thread\s+)?title\s*:\s*/i, '')
    .replace(/^["'“”‘’#*\s]+|["'“”‘’.*\s]+$/g, '')
    .trim();
  return (t || mockTitle(firstMessage)).slice(0, 120);
}

export async function generateThreadTitle(firstMessage: string): Promise<string> {
  try {
    const res = await callLLM({
      task: 'title', tier: 'fast', model: modelFor('fast'), system: TITLE_SYSTEM,
      messages: [{ role: 'user', content: firstMessage.slice(0, 4000) }], maxTokens: 1000,
      // Structured output: only the title comes back (no "Title:" framing or extra lines).
      jsonSchema: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string' } } },
      mock: { reply: { title: mockTitle(firstMessage) } },
    }, { feature: 'title' }); // no workspace in this signature => not logged
    return cleanTitle(extractJson<{ title?: unknown }>(res.text)?.title, firstMessage);
  } catch {
    return mockTitle(firstMessage).slice(0, 120);
  }
}

/** Fill files.summary + files.docType from the first passages of an ingested file (best-effort). */
export async function summarizeFile(fileId: string): Promise<void> {
  const db = getDb();
  const [file] = await db.select().from(files).where(eq(files.id, fileId));
  if (!file) return;
  const chunks = await getFileChunks(fileId, { limit: 6 });
  const text = chunks.map((c) => c.text).join('\n\n').slice(0, 12_000);
  if (!text.trim()) return;
  const settings = await loadSettings(file.workspaceId).catch(() => null);
  const res = await callLLM({
    task: 'summary', tier: 'fast', model: modelFor('fast', settings?.allowedModelTiers), system: SUMMARY_SYSTEM,
    messages: [{ role: 'user', content: `File name: ${file.name}\n\n<document>\n${text}\n</document>` }],
    maxTokens: 2000, mock: { text: `${file.name}\n${text}` },
  }, { workspaceId: file.workspaceId, userId: file.uploadedBy, feature: 'summary' });
  const parsed = extractJson<{ summary?: string; docType?: string }>(res.text);
  const summary = (parsed?.summary ?? res.text).trim().slice(0, 1500);
  const docType = parsed?.docType ? String(parsed.docType).trim().slice(0, 80) : null;
  await db.update(files).set({ summary: summary || null, docType, updatedAt: new Date() }).where(eq(files.id, fileId));
}
