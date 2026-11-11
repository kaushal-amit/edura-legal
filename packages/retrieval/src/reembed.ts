import { detectLanguage } from '@edura/shared';
import { and, asc, chunks, eq, files, getDb } from '@edura/db';
import { embedWith, targetForModel } from './embed.js';
import { ftsVector, FileNotFoundError } from './ingest.js';

// Phase 6 — Multilingual (agent M). Background re-embedding: a file's chunks are embedded again with another
// model. Vectors, chunks.embeddingModel, chunks.language and chunks.tsv (full-text config) are updated together.
// The file stays 'ready' and its text is not changed, so search keeps working (same-model rule) during the run.

const EMBED_GROUP = 256;
const UPDATE_BATCH = 50;

/** Ready file ids of a workspace (what a `workspace` re-embed job fans out to). */
export async function readyFileIds(workspaceId: string): Promise<string[]> {
  const rows = await getDb().select({ id: files.id }).from(files)
    .where(and(eq(files.workspaceId, workspaceId), eq(files.status, 'ready')));
  return rows.map((r) => r.id);
}

/**
 * Re-embeds every chunk of one file with `model` (a local alias or HF id, or a Voyage model name).
 * Files that are not ready are skipped. Returns the number of chunks updated.
 */
export async function reembedFile(fileId: string, model: string): Promise<{ chunks: number; skipped: boolean }> {
  const db = getDb();
  const [file] = await db.select({ id: files.id, name: files.name, status: files.status, metadata: files.metadata })
    .from(files).where(eq(files.id, fileId));
  if (!file) throw new FileNotFoundError(`File not found: ${fileId}`);
  if (file.status !== 'ready') return { chunks: 0, skipped: true };

  const target = targetForModel(model);
  const rows = await db.select({ id: chunks.id, text: chunks.text, section: chunks.section })
    .from(chunks).where(eq(chunks.fileId, fileId)).orderBy(asc(chunks.ordinal));
  if (!rows.length) return { chunks: 0, skipped: false };

  // Embed first, then write, so a failed embed leaves the old vectors (and their model) intact.
  const prepared = rows.map((r) => {
    const body = (r.section ? r.section + '\n' : '') + r.text;
    return { id: r.id, body, language: detectLanguage(r.text) };
  });
  const vectors: number[][] = [];
  for (let i = 0; i < prepared.length; i += EMBED_GROUP) {
    const group = prepared.slice(i, i + EMBED_GROUP);
    vectors.push(...(await embedWith(target, group.map((p) => `${file.name}\n${p.body}`), 'document')));
  }

  for (let i = 0; i < prepared.length; i += UPDATE_BATCH) {
    const batch = prepared.slice(i, i + UPDATE_BATCH);
    await db.transaction(async (tx) => {
      for (let j = 0; j < batch.length; j++) {
        const p = batch[j]!;
        await tx.update(chunks).set({
          embedding: vectors[i + j],
          embeddingModel: target.model,
          language: p.language,
          tsv: ftsVector(p.language, p.body),
        }).where(eq(chunks.id, p.id));
      }
    });
  }

  await db.update(files).set({
    metadata: { ...(file.metadata ?? {}), embeddingModel: target.model },
    updatedAt: new Date(),
  }).where(eq(files.id, fileId));
  return { chunks: prepared.length, skipped: false };
}
