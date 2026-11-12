import { AsyncLocalStorage } from 'node:async_hooks';
import { BadRequestException, HttpException, Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor, type Type } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Observable } from 'rxjs';
import { channel, enqueueIngest, publish } from '@edura/queue';
import { FILE_PASSWORDS_FIELD, MAX_FILE_BYTES, type FilePasswordErrorDetails } from '@edura/shared';
import type { files } from '@edura/db';
import { ai, retrieval } from './lazy.js';
import type { AuthContext } from './types.js';

const logger = new Logger('Uploads');

/**
 * Phase 8 — I: passwords for protected uploads. The multipart field `passwords` (JSON: { "<file name>": "<password>" })
 * is read by the upload interceptors below and kept only for the lifetime of this request, in memory.
 */
const passwordStore = new AsyncLocalStorage<Record<string, string>>();

function readPasswords(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    return Object.fromEntries(Object.entries(obj as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  } catch { return {}; }
}

/** Wraps a multer interceptor so the request's `passwords` field is available to storeUploads. */
function withPasswords(Base: Type<NestInterceptor>): Type<NestInterceptor> {
  @Injectable()
  class WithPasswords implements NestInterceptor {
    private readonly inner = new Base();
    async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
      return this.inner.intercept(context, {
        handle: () => new Observable((sub) => {
          const body = context.switchToHttp().getRequest<{ body?: Record<string, unknown> }>().body;
          return passwordStore.run(readPasswords(body?.[FILE_PASSWORDS_FIELD]), () => next.handle().subscribe(sub));
        }),
      }) as Promise<Observable<unknown>>;
    }
  }
  return WithPasswords;
}

/** multipart field `files` (many), kept in memory, 500 MB per file. */
export const UploadFiles = () =>
  withPasswords(FilesInterceptor('files', 100, { storage: memoryStorage(), limits: { fileSize: MAX_FILE_BYTES } }));

/** multipart field `file` (single small file, e.g. a CSV import). */
export const UploadSingle = (maxBytes = 10 * 1024 * 1024) =>
  withPasswords(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: maxBytes } }));

/** Multer decodes filenames as latin1; browsers send UTF-8. */
export function uploadName(f: Express.Multer.File): string {
  const raw = f.originalname ?? 'file';
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  const name = decoded.includes('�') ? raw : decoded;
  // Strip any client-supplied path.
  return name.split(/[\\/]/).pop() || 'file';
}

/**
 * Checks every file for password protection before anything is stored, so a retry with passwords never duplicates
 * files. Returns the passwords to use for files that were unlocked; throws 422 { code: password_required |
 * password_incorrect, fileName, fileNames } when one or more files need a (correct) password.
 */
async function checkPasswords(uploaded: Express.Multer.File[]): Promise<Map<Express.Multer.File, string>> {
  const passwords = passwordStore.getStore() ?? {};
  const unlocked = new Map<Express.Multer.File, string>();
  const missing: string[] = []; const wrong: string[] = [];
  for (const f of uploaded) {
    const name = uploadName(f);
    const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
    const pw = passwords[name];
    let state: Awaited<ReturnType<ReturnType<typeof retrieval>['checkProtection']>>;
    try {
      state = await retrieval().checkProtection(f.buffer, ext, name, pw);
    } catch (err) {
      logger.warn(`protection check failed for ${name}: ${(err as Error).message}`);
      continue; // let the normal ingest report an unreadable file
    }
    if (state === 'required') missing.push(name);
    else if (state === 'incorrect') wrong.push(name);
    else if (state === 'unlocked' && pw) unlocked.set(f, pw);
  }
  if (missing.length || wrong.length) {
    const first = wrong[0] ?? missing[0];
    const code = wrong.length ? 'password_incorrect' : 'password_required';
    const details: FilePasswordErrorDetails = { code, fileName: first, fileNames: [...wrong, ...missing] };
    throw new HttpException({
      message: wrong.length ? `The password for ${first} is not correct.` : `${first} is password-protected. Enter its password to upload it.`,
      details,
    }, 422);
  }
  return unlocked;
}

/**
 * Protected files are read in this process with the password held only in memory (it is never written to the
 * queue, the database or the logs), instead of being queued for the worker.
 */
function ingestInProcess(row: typeof files.$inferSelect, password: string): void {
  void (async () => {
    const emit = (status: string, error?: string) => {
      if (!row.projectId) return;
      void publish(channel.files(row.projectId), { type: 'file.status', fileId: row.id, status, ...(error ? { error } : {}) }).catch(() => undefined);
    };
    try {
      ai().registerIngestVision();
      await retrieval().ingestFile(row.id, (s) => { if (s !== 'failed') emit(s); }, { password });
    } catch (err) {
      const msg = (err as Error).message;
      emit('failed', msg);
      logger.error(`in-process ingest failed for ${row.id}: ${msg}`);
    }
  })();
}

/** Stores each upload (encrypted, via @edura/retrieval) and enqueues its ingestion. */
export async function storeUploads(
  auth: AuthContext,
  uploaded: Express.Multer.File[] | undefined,
  target: { projectId?: string | null; folderId?: string | null; threadId?: string | null },
): Promise<Array<typeof files.$inferSelect>> {
  if (!uploaded || uploaded.length === 0) throw new BadRequestException("No files uploaded (multipart field 'files')");
  const unlocked = await checkPasswords(uploaded);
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
    const password = unlocked.get(f);
    if (password) {
      ingestInProcess(row, password);
    } else {
      try {
        await enqueueIngest({ fileId: row.id });
      } catch (err) {
        logger.error(`failed to enqueue ingest for ${row.id}: ${(err as Error).message}`);
      }
    }
    saved.push(row);
  }
  return saved;
}
