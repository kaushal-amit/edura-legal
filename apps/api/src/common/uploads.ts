import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { enqueueIngest } from '@edura/queue';
import { MAX_FILE_BYTES } from '@edura/shared';
import type { files } from '@edura/db';
import { ai, retrieval } from './lazy.js';
import type { AuthContext } from './types.js';

const logger = new Logger('Uploads');

/** multipart field `files` (many), kept in memory, 500 MB per file. */
export const UploadFiles = () =>
  FilesInterceptor('files', 100, { storage: memoryStorage(), limits: { fileSize: MAX_FILE_BYTES } });

/** multipart field `file` (single small file, e.g. a CSV import). */
export const UploadSingle = (maxBytes = 10 * 1024 * 1024) =>
  FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: maxBytes } });

/** Multer decodes filenames as latin1; browsers send UTF-8. */
export function uploadName(f: Express.Multer.File): string {
  const raw = f.originalname ?? 'file';
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  const name = decoded.includes('�') ? raw : decoded;
  // Strip any client-supplied path.
  return name.split(/[\\/]/).pop() || 'file';
}

/** Stores each upload (encrypted, via @edura/retrieval) and enqueues its ingestion. */
export async function storeUploads(
  auth: AuthContext,
  uploaded: Express.Multer.File[] | undefined,
  target: { projectId?: string | null; folderId?: string | null; threadId?: string | null },
): Promise<Array<typeof files.$inferSelect>> {
  if (!uploaded || uploaded.length === 0) throw new BadRequestException("No files uploaded (multipart field 'files')");
  const saved: Array<typeof files.$inferSelect> = [];
  for (const f of uploaded) {
    let row: typeof files.$inferSelect;
    // Workspace DLP policy (scope "uploads"): block mode refuses the file with 422; other modes only audit.
    await ai().dlpCheckUpload(auth.workspace.id, auth.user.id, uploadName(f), f.buffer);
    try {
      row = await retrieval().saveUpload({
        workspaceId: auth.workspace.id,
        userId: auth.user.id,
        projectId: target.projectId ?? null,
        folderId: target.folderId ?? null,
        threadId: target.threadId ?? null,
        name: uploadName(f),
        mimeType: f.mimetype || 'application/octet-stream',
        buffer: f.buffer,
      });
    } catch (err) {
      if (err instanceof HttpException) throw err;
      // saveUpload rejects bad extensions / sizes with UploadValidationError (statusCode 400).
      const e = err as Error & { statusCode?: number };
      if (e.statusCode === 400 || e.name === 'UploadValidationError') throw new BadRequestException(e.message);
      throw err;
    }
    try {
      await enqueueIngest({ fileId: row.id });
    } catch (err) {
      logger.error(`failed to enqueue ingest for ${row.id}: ${(err as Error).message}`);
    }
    saved.push(row);
  }
  return saved;
}
