import { createHash, randomUUID } from 'node:crypto';
import { decryptBytes, encryptBytes, eq, files, getDb, unwrapDataKey, workspaces } from '@edura/db';
import { MAX_FILE_BYTES, SUPPORTED_EXTENSIONS } from '@edura/shared';
import { getStorage } from './storage.js';

const dekCache = new Map<string, Buffer>();

/** The workspace's unwrapped data key (cached in-process). */
export async function workspaceDataKey(workspaceId: string): Promise<Buffer> {
  const hit = dekCache.get(workspaceId);
  if (hit) return hit;
  const [ws] = await getDb().select({ k: workspaces.wrappedDataKey }).from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!ws) throw new Error(`Workspace not found: ${workspaceId}`);
  const key = unwrapDataKey(ws.k);
  dekCache.set(workspaceId, key);
  return key;
}

export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

export class UploadValidationError extends Error {
  readonly statusCode = 400;
}

export function validateUpload(name: string, size: number): string {
  const ext = fileExtension(name);
  if (!ext || !(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new UploadValidationError(`Unsupported file type${ext ? ` .${ext}` : ''}: ${name}`);
  }
  if (size <= 0) throw new UploadValidationError(`File is empty: ${name}`);
  if (size > MAX_FILE_BYTES) throw new UploadValidationError(`File exceeds ${Math.round(MAX_FILE_BYTES / 1048576)} MB: ${name}`);
  return ext;
}

/** Validates, encrypts with the workspace data key, stores, and inserts a files row (status 'uploaded'). */
export async function saveUpload(input: {
  workspaceId: string; userId: string; projectId?: string | null; folderId?: string | null; threadId?: string | null;
  name: string; mimeType: string; buffer: Buffer;
}): Promise<typeof files.$inferSelect> {
  const ext = validateUpload(input.name, input.buffer.length);
  const sha256 = createHash('sha256').update(input.buffer).digest('hex');
  const id = randomUUID();
  const storageKey = `${input.workspaceId}/${id}.${ext}.enc`;
  const key = await workspaceDataKey(input.workspaceId);
  const storage = getStorage();
  await storage.put(storageKey, encryptBytes(key, input.buffer));
  try {
    const [row] = await getDb().insert(files).values({
      id,
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? null,
      folderId: input.folderId ?? null,
      threadId: input.threadId ?? null,
      uploadedBy: input.userId,
      name: input.name,
      mimeType: input.mimeType || 'application/octet-stream',
      ext,
      sizeBytes: input.buffer.length,
      sha256,
      storageKey,
      status: 'uploaded',
    }).returning();
    return row;
  } catch (e) {
    await storage.delete(storageKey).catch(() => undefined);
    throw e;
  }
}

/** Reads and decrypts the original bytes of a file. */
export async function readFileContent(fileId: string): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const [f] = await getDb().select().from(files).where(eq(files.id, fileId));
  if (!f) throw new Error(`File not found: ${fileId}`);
  const key = await workspaceDataKey(f.workspaceId);
  const blob = await getStorage().get(f.storageKey);
  return { name: f.name, mimeType: f.mimeType, buffer: decryptBytes(key, blob) };
}

/** Deletes the stored blob and the files row (chunks/file_texts cascade). */
export async function deleteFile(fileId: string): Promise<void> {
  const db = getDb();
  const [f] = await db.select({ storageKey: files.storageKey }).from(files).where(eq(files.id, fileId));
  if (!f) return;
  await db.delete(files).where(eq(files.id, fileId));
  await getStorage().delete(f.storageKey).catch(() => undefined);
}
