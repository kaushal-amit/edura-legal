import type { FileStatus } from '@edura/shared';
import { chunks, eq, fileTexts, files, getDb, sql } from '@edura/db';
import { chunkText } from './chunk.js';
import { embedTexts, embeddingBackend } from './embed.js';
import { readFileContent } from './files.js';
import { joinPages, parseDocument } from './parse.js';

export class FileNotFoundError extends Error {}

const INSERT_BATCH = 100;
const EMBED_GROUP = 256;

/**
 * parse → file_texts → chunk → embed → chunks(+tsv). Status: uploaded→parsing→embedding→ready|failed.
 * Idempotent: re-ingest replaces the file's text and chunks atomically. Rethrows on failure
 * (after setting status 'failed' + error).
 */
export async function ingestFile(fileId: string, onStatus?: (s: FileStatus) => void): Promise<void> {
  const db = getDb();
  const [file] = await db.select().from(files).where(eq(files.id, fileId));
  if (!file) throw new FileNotFoundError(`File not found: ${fileId}`);

  const setStatus = async (status: FileStatus, extra: Partial<typeof files.$inferInsert> = {}) => {
    await db.update(files).set({ status, updatedAt: new Date(), ...extra }).where(eq(files.id, fileId));
    try { onStatus?.(status); } catch { /* listener errors must not break ingestion */ }
  };

  try {
    await setStatus('parsing', { error: null });
    const { buffer } = await readFileContent(fileId);
    // Phase 3 (scans): pages already transcribed at upload (file.metadata.ocrPages) are used as the
    // text, so an image-only PDF built from phone photos is searchable without re-OCR here.
    const ocrPages = (file.metadata as Record<string, unknown> | null)?.ocrPages;
    const parsed = Array.isArray(ocrPages) && ocrPages.length > 0 && ocrPages.every((p) => typeof p === 'string')
      ? { ...joinPages(ocrPages as string[]), metadata: { ocr: true, source: 'scan' } as Record<string, unknown> }
      : await parseDocument(buffer, file.ext);
    if (!parsed.text.replace(/\s/g, '').length) {
      throw new Error(parsed.metadata.needsOcr
        ? 'No extractable text: this PDF appears to be scanned (image-only). OCR for PDFs is not supported yet.'
        : 'No extractable text found in this file.');
    }

    const drafts = chunkText(parsed.text, parsed.pages);
    await setStatus('embedding');

    const vectors: number[][] = [];
    for (let i = 0; i < drafts.length; i += EMBED_GROUP) {
      const group = drafts.slice(i, i + EMBED_GROUP);
      const section = (d: (typeof drafts)[number]) => (d.section ? `${d.section}\n` : '');
      vectors.push(...(await embedTexts(group.map((d) => `${file.name}\n${section(d)}${d.text}`), 'document')));
    }

    const pageCount = parsed.pages.length || null;
    const metadata = {
      ...(file.metadata ?? {}),
      ...Object.fromEntries(Object.entries(parsed.metadata).filter(([, v]) => v !== undefined)),
      embeddingModel: embeddingBackend(),
      chunkCount: drafts.length,
    };

    await db.transaction(async (tx) => {
      await tx.insert(fileTexts).values({ fileId, text: parsed.text, pages: parsed.pages })
        .onConflictDoUpdate({ target: fileTexts.fileId, set: { text: parsed.text, pages: parsed.pages } });
      await tx.delete(chunks).where(eq(chunks.fileId, fileId));
      for (let i = 0; i < drafts.length; i += INSERT_BATCH) {
        const rows = drafts.slice(i, i + INSERT_BATCH).map((d, j) => ({
          fileId,
          workspaceId: file.workspaceId,
          projectId: file.projectId,
          ordinal: d.ordinal,
          text: d.text,
          section: d.section,
          page: d.page,
          charStart: d.charStart,
          charEnd: d.charEnd,
          tokenCount: d.tokenCount,
          embedding: vectors[i + j],
          tsv: sql`to_tsvector('english', ${(d.section ? d.section + '\n' : '') + d.text})`,
        }));
        await tx.insert(chunks).values(rows as any);
      }
      await tx.update(files).set({ pageCount, metadata, updatedAt: new Date() }).where(eq(files.id, fileId));
    });

    await setStatus('ready', { error: null });
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    await setStatus('failed', { error: msg.slice(0, 2000) }).catch(() => undefined);
    throw e;
  }
}
