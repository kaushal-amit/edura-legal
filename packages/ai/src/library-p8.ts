// Phase 8 — G (G15): the Library template store, shared with agent F (document generation and exports use the
// uploaded templates). Templates are encrypted with the workspace data key, like Vault files, but are not Vault files
// (they are never ingested or searched).
//
// API for other modules (agent F):
//   listLibraryTemplates(workspaceId, userId, { format? })  → LibraryTemplateDTO[] the user may use
//   loadLibraryTemplate(workspaceId, userId, templateId)    → { template, buffer } | null (null = not found / not visible)
//   markLibraryTemplateUsed(templateId)                     → bumps the use counter
import { createHash, randomUUID } from 'node:crypto';
import { and, decryptBytes, desc, encryptBytes, eq, getDb, libraryTemplates, or, sql, users } from '@edura/db';
import { getStorage, workspaceDataKey } from '@edura/retrieval';
import { LIBRARY_TEMPLATE_FORMATS, LIBRARY_TEMPLATE_MAX_BYTES, type LibraryTemplateDTO, type LibraryTemplateFormat } from '@edura/shared';

type Row = typeof libraryTemplates.$inferSelect;

const MIME: Record<LibraryTemplateFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export class TemplateValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) { super(message); this.name = 'TemplateValidationError'; }
}

/** Format from the file name; the content must be an Office Open XML package (a zip). */
export function templateFormatOf(fileName: string, buffer: Buffer): LibraryTemplateFormat {
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  // .dotx / .xltx / .potx templates are the same packages.
  const map: Record<string, LibraryTemplateFormat> = { docx: 'docx', dotx: 'docx', xlsx: 'xlsx', xltx: 'xlsx', pptx: 'pptx', potx: 'pptx' };
  const format = map[ext];
  if (!format || !(LIBRARY_TEMPLATE_FORMATS as readonly string[]).includes(format)) throw new TemplateValidationError('Templates must be .docx, .xlsx or .pptx (or .dotx, .xltx, .potx) files');
  if (buffer.length === 0) throw new TemplateValidationError('The file is empty');
  if (buffer.length > LIBRARY_TEMPLATE_MAX_BYTES) throw new TemplateValidationError('The template is larger than 20 MB');
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw new TemplateValidationError('The file is not a valid Office document');
  return format;
}

export function toLibraryTemplateDTO(r: Row, ownerName: string): LibraryTemplateDTO {
  return {
    id: r.id, name: r.name, description: r.description, format: r.format, fileName: r.fileName, sizeBytes: r.sizeBytes,
    practiceAreas: r.practiceAreas ?? [], published: r.published, ownerId: r.ownerId, ownerName, useCount: r.useCount,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

export async function saveLibraryTemplate(a: {
  workspaceId: string; userId: string; fileName: string; buffer: Buffer; name?: string; description?: string; practiceAreas?: string[]; published?: boolean;
}): Promise<Row> {
  const format = templateFormatOf(a.fileName, a.buffer);
  const id = randomUUID();
  const storageKey = `${a.workspaceId}/templates/${id}.${format}.enc`;
  const key = await workspaceDataKey(a.workspaceId);
  await getStorage().put(storageKey, encryptBytes(key, a.buffer));
  try {
    const [row] = await getDb().insert(libraryTemplates).values({
      id, workspaceId: a.workspaceId, ownerId: a.userId,
      name: (a.name?.trim() || a.fileName.replace(/\.[^.]+$/, '')).slice(0, 200), description: a.description ?? '', format,
      fileName: a.fileName.slice(0, 255), mimeType: MIME[format], sizeBytes: a.buffer.length,
      sha256: createHash('sha256').update(a.buffer).digest('hex'), storageKey,
      practiceAreas: a.practiceAreas ?? [], published: a.published ?? false,
    }).returning();
    return row!;
  } catch (e) {
    await getStorage().delete(storageKey).catch(() => undefined);
    throw e;
  }
}

/** Own templates plus templates published to the workspace. */
export async function listLibraryTemplates(workspaceId: string, userId: string, opts: { format?: LibraryTemplateFormat; all?: boolean } = {}): Promise<LibraryTemplateDTO[]> {
  const rows = await getDb().select({ t: libraryTemplates, ownerName: users.name }).from(libraryTemplates)
    .innerJoin(users, eq(users.id, libraryTemplates.ownerId))
    .where(and(
      eq(libraryTemplates.workspaceId, workspaceId),
      opts.all ? undefined : or(eq(libraryTemplates.ownerId, userId), eq(libraryTemplates.published, true)),
      opts.format ? eq(libraryTemplates.format, opts.format) : undefined,
    ))
    .orderBy(desc(libraryTemplates.useCount), desc(libraryTemplates.createdAt)).limit(500);
  return rows.map((r) => toLibraryTemplateDTO(r.t, r.ownerName));
}

/** A template row the user may see (own, published, or any when `admin`). */
export async function findLibraryTemplate(workspaceId: string, userId: string, templateId: string, admin = false): Promise<Row | null> {
  if (!/^[0-9a-f-]{36}$/i.test(templateId)) return null;
  const [row] = await getDb().select().from(libraryTemplates)
    .where(and(eq(libraryTemplates.id, templateId), eq(libraryTemplates.workspaceId, workspaceId))).limit(1);
  if (!row || (!admin && row.ownerId !== userId && !row.published)) return null;
  return row;
}

/** The template and its decrypted bytes, or null when the user cannot use it. */
export async function loadLibraryTemplate(workspaceId: string, userId: string, templateId: string): Promise<{ template: LibraryTemplateDTO; buffer: Buffer } | null> {
  const row = await findLibraryTemplate(workspaceId, userId, templateId);
  if (!row) return null;
  const key = await workspaceDataKey(workspaceId);
  const buffer = decryptBytes(key, await getStorage().get(row.storageKey));
  const [owner] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, row.ownerId)).limit(1);
  return { template: toLibraryTemplateDTO(row, owner?.name ?? ''), buffer };
}

export async function markLibraryTemplateUsed(templateId: string): Promise<void> {
  await getDb().update(libraryTemplates).set({ useCount: sql`${libraryTemplates.useCount} + 1` }).where(eq(libraryTemplates.id, templateId));
}

export async function deleteLibraryTemplate(row: Row): Promise<void> {
  await getDb().delete(libraryTemplates).where(eq(libraryTemplates.id, row.id));
  await getStorage().delete(row.storageKey).catch(() => undefined);
}
