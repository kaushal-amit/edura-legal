import { AsyncLocalStorage } from 'node:async_hooks';
import { BadRequestException, HttpException, Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor, type Type } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import { createWriteStream, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { memoryStorage, type StorageEngine } from 'multer';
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

// ───────────── Phase 11 — S1 (F5): uploads stream to disk ─────────────
//
// Multipart uploads used to be buffered in API memory (up to 100 × 500 MB per request) before any check ran.
// Now each part streams to a temp file under UPLOAD_TMP_DIR (default <os tmp>/edura-uploads) while its bytes are
// counted. Limits: the route's per-file limit (multer), UPLOAD_MAX_REQUEST_BYTES per request (default 1 GB, checked
// against Content-Length up front and against the bytes actually received). Temp files are deleted when the
// response ends, whatever the outcome, and stale ones (crashes) are swept. `file.buffer` stays available as a
// lazy getter that reads the temp file on access, so handlers that need the bytes hold one file at a time.

export const uploadTmpDir = (): string => process.env.UPLOAD_TMP_DIR?.trim() || join(tmpdir(), 'edura-uploads');
export const uploadMaxRequestBytes = (): number => {
  const n = Number(process.env.UPLOAD_MAX_REQUEST_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1024 * 1024 * 1024;
};

/** Test hook: totals of what the disk storage has written (bytes never held in memory) and requests refused. */
export const uploadDiskStats = { files: 0, bytes: 0, rejected: 0 };

class PayloadTooLarge extends HttpException {
  constructor(max: number) {
    super({ message: `This upload is larger than the ${Math.round(max / 1048576)} MB allowed per request. Upload fewer or smaller files at once.` }, 413);
  }
}

const received = new WeakMap<object, { bytes: number }>();
let tmpReady: Promise<void> | null = null;
const ensureTmp = (): Promise<void> => (tmpReady ??= mkdir(uploadTmpDir(), { recursive: true }).then(() => undefined));

/** multer storage engine: streams each part to a temp file, enforcing the per-request byte cap as data arrives. */
const diskStorage: StorageEngine = {
  _handleFile(req, file, cb) {
    const max = uploadMaxRequestBytes();
    const counter = received.get(req) ?? { bytes: 0 };
    received.set(req, counter);
    ensureTmp().then(() => {
      const path = join(uploadTmpDir(), `${Date.now()}-${randomBytes(12).toString('hex')}.part`);
      const out = createWriteStream(path, { flags: 'wx', mode: 0o600 });
      let size = 0;
      let failed = false;
      const fail = (err: Error): void => {
        if (failed) return;
        failed = true;
        file.stream.unpipe(out);
        file.stream.resume(); // drain the rest of this part so busboy can finish
        out.destroy();
        void unlink(path).catch(() => undefined);
        cb(err);
      };
      file.stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        counter.bytes += chunk.length;
        if (counter.bytes > max) { uploadDiskStats.rejected++; fail(new PayloadTooLarge(max)); }
      });
      file.stream.on('error', (err: Error) => fail(err));
      out.on('error', (err) => fail(err));
      out.on('finish', () => {
        if (failed) return;
        uploadDiskStats.files++;
        uploadDiskStats.bytes += size;
        cb(null, { path, size, destination: uploadTmpDir(), filename: basename(path) });
      });
      file.stream.pipe(out);
    }, (err: Error) => cb(err));
  },
  _removeFile(_req, file, cb) {
    if (!file.path) { cb(null); return; }
    unlink(file.path).then(() => cb(null), () => cb(null));
  },
};

/** Reads an upload's bytes (temp file, or the in-memory buffer of the small single-file interceptor). */
export async function uploadBytes(f: Express.Multer.File): Promise<Buffer> {
  if (f.path) return readFile(f.path);
  return f.buffer;
}

/** Gives disk-stored files a lazy `buffer` (read on access, never cached) for handlers that use it directly. */
function lazyBuffers(list: Express.Multer.File[]): void {
  for (const f of list) {
    if (!f.path || Object.getOwnPropertyDescriptor(f, 'buffer')?.get) continue;
    Object.defineProperty(f, 'buffer', { configurable: true, enumerable: false, get: () => readFileSync(f.path) });
  }
}

function uploadedFiles(req: { file?: Express.Multer.File; files?: unknown }): Express.Multer.File[] {
  const out: Express.Multer.File[] = [];
  if (req.file) out.push(req.file);
  if (Array.isArray(req.files)) out.push(...(req.files as Express.Multer.File[]));
  else if (req.files && typeof req.files === 'object') {
    for (const v of Object.values(req.files as Record<string, Express.Multer.File[]>)) out.push(...v);
  }
  return out;
}

/** Deletes temp files older than 6 hours (left behind by a crash). Best effort, at most once an hour per process. */
let lastSweep = 0;
function sweepStale(): void {
  const now = Date.now();
  if (now - lastSweep < 60 * 60 * 1000) return;
  lastSweep = now;
  void (async () => {
    try {
      for (const name of await readdir(uploadTmpDir())) {
        if (!name.endsWith('.part')) continue;
        const full = join(uploadTmpDir(), name);
        const st = await stat(full).catch(() => null);
        if (st && now - st.mtimeMs > 6 * 60 * 60 * 1000) await unlink(full).catch(() => undefined);
      }
    } catch { /* directory missing: nothing to sweep */ }
  })();
}

/**
 * Wraps a multer interceptor: rejects a declared Content-Length over the per-request cap before reading anything,
 * makes the request's `passwords` field available to storeUploads, and deletes the temp files when the response ends.
 */
function withUploadHandling(Base: Type<NestInterceptor>): Type<NestInterceptor> {
  @Injectable()
  class WithUploadHandling implements NestInterceptor {
    private readonly inner = new Base();
    async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
      const http = context.switchToHttp();
      const req = http.getRequest<{
        headers: Record<string, string | undefined>; body?: Record<string, unknown>; file?: Express.Multer.File; files?: unknown; resume(): void;
      }>();
      const res = http.getResponse<{ once(ev: string, fn: () => void): void; setHeader(k: string, v: string): void }>();
      const max = uploadMaxRequestBytes();
      const declared = Number(req.headers['content-length'] ?? 0);
      if (declared > max) {
        uploadDiskStats.rejected++;
        // Nothing is kept: the body is drained and discarded so the client can read the 413.
        req.resume();
        throw new PayloadTooLarge(max);
      }
      sweepStale();
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        for (const f of uploadedFiles(req)) if (f.path) void unlink(f.path).catch(() => undefined);
      };
      res.once('close', cleanup);
      res.once('finish', cleanup);
      return this.inner.intercept(context, {
        handle: () => new Observable((sub) => {
          lazyBuffers(uploadedFiles(req));
          return passwordStore.run(readPasswords(req.body?.[FILE_PASSWORDS_FIELD]), () => next.handle().subscribe(sub));
        }),
      }) as Promise<Observable<unknown>>;
    }
  }
  return WithUploadHandling;
}

/**
 * Phase 11 — S1 (F5): a multi-file interceptor that streams to disk. Use it for every multipart route that accepts
 * more than a few megabytes (field name, file count, per-file byte limit).
 */
export const DiskUploads = (field = 'files', maxCount = 100, maxFileBytes = MAX_FILE_BYTES) =>
  withUploadHandling(FilesInterceptor(field, maxCount, { storage: diskStorage, limits: { fileSize: maxFileBytes, files: maxCount } }));

/** multipart field `files` (up to `maxCount`, default 100), streamed to disk, 500 MB per file. */
export const UploadFiles = (maxCount = 100) => DiskUploads('files', maxCount, MAX_FILE_BYTES);

/** multipart field `file` (single small file, e.g. a CSV import), in memory. */
export const UploadSingle = (maxBytes = 10 * 1024 * 1024) =>
  withUploadHandling(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: maxBytes } }));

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
      state = await retrieval().checkProtection(await uploadBytes(f), ext, name, pw);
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
    const bytes = await uploadBytes(f); // one file in memory at a time (Phase 11 — S1, F5)
    // Workspace DLP policy (scope "uploads"): block mode refuses the file with 422; other modes only audit.
    await ai().dlpCheckUpload(auth.workspace.id, auth.user.id, uploadName(f), bytes);
    try {
      row = await retrieval().saveUpload({
        workspaceId: auth.workspace.id,
        userId: auth.user.id,
        projectId: target.projectId ?? null,
        folderId: target.folderId ?? null,
        threadId: target.threadId ?? null,
        name: uploadName(f),
        mimeType: f.mimetype || 'application/octet-stream',
        buffer: bytes,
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
