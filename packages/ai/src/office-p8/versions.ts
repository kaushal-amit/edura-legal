// Phase 8 — F: Vault file versions and the edit service shared by the API (Assist action on a Vault file) and the
// agent executor (the office_edit workflow step). The original is never changed: every edit is a NEW files row,
// linked into the file's lineage in `file_versions`, and ingested like any upload.
import { and, asc, desc, eq, fileVersions, files, getDb, inArray, isNull, officeEdits, projects, users } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import { readFileContent, saveUpload } from '@edura/retrieval';
import {
  OFFICE_EDIT_MAX_BYTES, isOfficeEditFormat,
  type FileVersionDTO, type ModelTier, type OfficeChange, type OfficeEditDTO, type OfficeEditFormat,
} from '@edura/shared';
import { audit } from '../context.js';
import { planOfficeEdit } from './edit.js';
import { applyOfficeChanges, extractOfficeUnits } from './ooxml.js';

type FileRow = typeof files.$inferSelect;
type EditRow = typeof officeEdits.$inferSelect;

export class OfficeEditError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 413 | 422 = 422) { super(message); this.name = 'OfficeEditError'; }
}

const baseName = (name: string) => name.replace(/\.[^.]+$/, '').replace(/\s*\(v\d+\)$/, '') || 'document';

/** The lineage a file belongs to: its root and every version row (ordered), creating nothing. */
export async function fileLineage(fileId: string): Promise<{ rootFileId: string; rows: (typeof fileVersions.$inferSelect)[] }> {
  const db = getDb();
  const [own] = await db.select().from(fileVersions).where(eq(fileVersions.fileId, fileId)).limit(1);
  const rootFileId = own?.rootFileId ?? fileId;
  const rows = await db.select().from(fileVersions).where(eq(fileVersions.rootFileId, rootFileId)).orderBy(asc(fileVersions.version));
  return { rootFileId, rows };
}

/** Versions of a file's lineage (the original is version 1 even before any edit). Deleted versions are left out. */
export async function listFileVersions(fileId: string): Promise<FileVersionDTO[]> {
  const db = getDb();
  const { rootFileId, rows } = await fileLineage(fileId);
  const ids = [...new Set([rootFileId, ...rows.map((r) => r.fileId)])];
  const fileRows = await db.select({ f: files, userName: users.name }).from(files).leftJoin(users, eq(users.id, files.uploadedBy))
    .where(and(inArray(files.id, ids), isNull(files.deletedAt)));
  const byId = new Map(fileRows.map((r) => [r.f.id, r]));
  const list: Omit<FileVersionDTO, 'latest'>[] = [];
  const root = byId.get(rootFileId);
  if (root && !rows.some((r) => r.fileId === rootFileId)) {
    list.push({ fileId: rootFileId, version: 1, name: root.f.name, sizeBytes: root.f.sizeBytes, status: root.f.status, operation: 'original', summary: '', createdBy: root.f.uploadedBy, createdByName: root.userName, createdAt: root.f.createdAt.toISOString(), current: rootFileId === fileId });
  }
  for (const r of rows) {
    const f = byId.get(r.fileId);
    if (!f) continue;
    list.push({ fileId: r.fileId, version: r.version, name: f.f.name, sizeBytes: f.f.sizeBytes, status: f.f.status, operation: r.operation, summary: r.summary, createdBy: r.createdBy, createdByName: f.userName, createdAt: r.createdAt.toISOString(), current: r.fileId === fileId });
  }
  list.sort((a, b) => b.version - a.version);
  return list.map((v, i) => ({ ...v, latest: i === 0 }));
}

/**
 * Store `buffer` as the next version of `source`'s lineage (same project / folder, or `projectId` when given; null
 * keeps it as the user's loose file). Returns the new file row and its version number.
 */
export async function saveFileVersion(a: {
  workspaceId: string; userId: string; source: FileRow; buffer: Buffer; operation: 'edit' | 'restore'; summary: string;
  metadata?: Record<string, unknown>; projectId?: string | null; ingest?: boolean;
}): Promise<{ file: FileRow; version: number }> {
  const db = getDb();
  const { rootFileId, rows } = await fileLineage(a.source.id);
  if (!rows.some((r) => r.fileId === rootFileId)) {
    const [root] = await db.select().from(files).where(eq(files.id, rootFileId)).limit(1);
    await db.insert(fileVersions).values({
      workspaceId: a.workspaceId, rootFileId, fileId: rootFileId, parentFileId: null, version: 1, operation: 'original',
      createdBy: root?.uploadedBy ?? null, summary: '', createdAt: root?.createdAt,
    }).onConflictDoNothing();
  }
  const projectId = a.projectId === undefined ? a.source.projectId : a.projectId;
  for (let attempt = 0; attempt < 3; attempt++) {
    const [top] = await db.select({ v: fileVersions.version }).from(fileVersions).where(eq(fileVersions.rootFileId, rootFileId)).orderBy(desc(fileVersions.version)).limit(1);
    const version = Math.max(1, top?.v ?? 1) + 1;
    const name = `${baseName(a.source.name)} (v${version}).${a.source.ext}`;
    const file = await saveUpload({
      workspaceId: a.workspaceId, userId: a.userId, projectId, folderId: projectId === a.source.projectId ? a.source.folderId : null,
      threadId: projectId ? null : a.source.threadId, name, mimeType: a.source.mimeType, buffer: a.buffer,
    });
    try {
      await db.insert(fileVersions).values({
        workspaceId: a.workspaceId, rootFileId, fileId: file.id, parentFileId: a.source.id, version, operation: a.operation,
        summary: a.summary.slice(0, 2000), createdBy: a.userId, metadata: a.metadata ?? {},
      });
    } catch (err) {
      // Another edit took this version number: drop the copy and try the next number.
      await db.delete(files).where(eq(files.id, file.id)).catch(() => undefined);
      if (attempt === 2 || !/file_versions_root_version_uq|duplicate key/i.test((err as Error).message)) throw err;
      continue;
    }
    if (a.ingest !== false) await enqueueIngest({ fileId: file.id }).catch((e: Error) => console.warn(`[ai] enqueue ingest ${file.id}: ${e.message}`));
    return { file, version };
  }
  throw new Error('Could not store the new version');
}

export function officeEditDTO(r: EditRow, fileName: string): OfficeEditDTO {
  return {
    id: r.id, fileId: r.fileId, fileName, format: r.format, instructions: r.instructions, status: r.status, summary: r.summary,
    changes: r.changes as unknown as OfficeChange[], resultFileId: r.resultFileId, error: r.error, createdAt: r.createdAt.toISOString(),
  };
}

async function loadSource(workspaceId: string, fileId: string): Promise<FileRow & { format: OfficeEditFormat }> {
  const [f] = await getDb().select().from(files).where(and(eq(files.id, fileId), eq(files.workspaceId, workspaceId), isNull(files.deletedAt))).limit(1);
  if (!f) throw new OfficeEditError('File not found', 404);
  const ext = f.ext.toLowerCase();
  if (!isOfficeEditFormat(ext)) throw new OfficeEditError('Only Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files can be edited in place', 400);
  if (f.sizeBytes > OFFICE_EDIT_MAX_BYTES) throw new OfficeEditError('This file is too large to edit in place', 413);
  return { ...f, format: ext };
}

/** Propose an edit (stored as `proposed`); with `apply`, write the new version at once. */
export async function proposeOfficeEdit(a: {
  workspaceId: string; userId: string; fileId: string; instructions: string; origin?: 'assist' | 'agent' | 'api';
  allowed?: ModelTier[]; apply?: boolean; projectId?: string | null; feature?: string; signal?: AbortSignal; metadata?: Record<string, unknown>;
}): Promise<{ edit: OfficeEditDTO; file: FileRow | null; version: number | null }> {
  const src = await loadSource(a.workspaceId, a.fileId);
  const { buffer } = await readFileContent(src.id);
  let units;
  try { units = await extractOfficeUnits(src.format, buffer); } catch (err) { throw new OfficeEditError(`The file could not be read: ${(err as Error).message}`, 422); }
  const plan = await planOfficeEdit({
    format: src.format, fileName: src.name, instructions: a.instructions, units, allowed: a.allowed, signal: a.signal,
    usage: { workspaceId: a.workspaceId, userId: a.userId, feature: a.feature ?? 'office_edit' },
  });
  const [row] = await getDb().insert(officeEdits).values({
    workspaceId: a.workspaceId, userId: a.userId, fileId: src.id, fileSha256: src.sha256, format: src.format,
    instructions: a.instructions.slice(0, 8000), summary: plan.summary, changes: plan.changes as unknown as Record<string, unknown>[],
    origin: a.origin ?? 'assist', metadata: { model: plan.model, units: units.length, ...(a.metadata ?? {}) },
  }).returning();
  await audit({
    workspaceId: a.workspaceId, userId: a.userId, action: 'office.edit_propose', resourceType: 'file', resourceId: src.id,
    metadata: { editId: row!.id, format: src.format, changes: plan.changes.length, origin: a.origin ?? 'assist' },
  });
  if (!a.apply || !plan.changes.length) return { edit: officeEditDTO(row!, src.name), file: null, version: null };
  const applied = await applyOfficeEdit({ workspaceId: a.workspaceId, userId: a.userId, editId: row!.id, projectId: a.projectId });
  return applied;
}

/** Apply a proposed edit (all its changes, or the chosen indexes) as a new version of the file. */
export async function applyOfficeEdit(a: {
  workspaceId: string; userId: string; editId: string; changes?: number[]; projectId?: string | null;
}): Promise<{ edit: OfficeEditDTO; file: FileRow; version: number }> {
  const db = getDb();
  const [row] = await db.select().from(officeEdits).where(and(eq(officeEdits.id, a.editId), eq(officeEdits.workspaceId, a.workspaceId))).limit(1);
  if (!row) throw new OfficeEditError('Edit not found', 404);
  if (row.status !== 'proposed') throw new OfficeEditError(`This edit was already ${row.status}`, 409);
  const src = await loadSource(a.workspaceId, row.fileId);
  if (src.sha256 !== row.fileSha256) throw new OfficeEditError('The file changed after this edit was proposed; propose it again', 409);
  const all = row.changes as unknown as OfficeChange[];
  const chosen = a.changes ? all.filter((_, i) => a.changes!.includes(i)) : all;
  if (!chosen.length) throw new OfficeEditError('Choose at least one change to apply', 400);
  // Claim the row first so two concurrent applies cannot both write a version.
  const claimed = await db.update(officeEdits).set({ status: 'applied', decidedAt: new Date() })
    .where(and(eq(officeEdits.id, row.id), eq(officeEdits.status, 'proposed'))).returning({ id: officeEdits.id });
  if (!claimed.length) throw new OfficeEditError('This edit was already decided', 409);
  try {
    const { buffer } = await readFileContent(src.id);
    const out = await applyOfficeChanges(src.format, buffer, chosen);
    if (!out.applied) throw new OfficeEditError(`No change could be applied: ${out.skipped.map((s) => s.reason).slice(0, 3).join('; ')}`, 409);
    const saved = await saveFileVersion({
      workspaceId: a.workspaceId, userId: a.userId, source: src, buffer: out.buffer, operation: 'edit', summary: row.summary,
      metadata: { editId: row.id, applied: out.applied, skipped: out.skipped.length }, projectId: a.projectId,
    });
    const [updated] = await db.update(officeEdits).set({
      resultFileId: saved.file.id, metadata: { ...row.metadata, applied: out.applied, skipped: out.skipped, chosen: chosen.length },
    }).where(eq(officeEdits.id, row.id)).returning();
    await audit({
      workspaceId: a.workspaceId, userId: a.userId, action: 'office.edit_apply', resourceType: 'file', resourceId: src.id,
      metadata: { editId: row.id, newFileId: saved.file.id, version: saved.version, applied: out.applied, skipped: out.skipped.length },
    });
    return { edit: officeEditDTO(updated!, src.name), file: saved.file, version: saved.version };
  } catch (err) {
    await db.update(officeEdits).set({ status: 'failed', error: (err as Error).message.slice(0, 1000) }).where(eq(officeEdits.id, row.id));
    throw err;
  }
}

/** Restore an older version: its content becomes the newest version (nothing is deleted). */
export async function restoreFileVersion(a: { workspaceId: string; userId: string; fileId: string; projectId?: string | null }): Promise<{ file: FileRow; version: number }> {
  const [src] = await getDb().select().from(files).where(and(eq(files.id, a.fileId), eq(files.workspaceId, a.workspaceId), isNull(files.deletedAt))).limit(1);
  if (!src) throw new OfficeEditError('File not found', 404);
  const { buffer } = await readFileContent(src.id);
  const versions = await listFileVersions(src.id);
  const v = versions.find((x) => x.fileId === src.id)?.version ?? 1;
  const saved = await saveFileVersion({ workspaceId: a.workspaceId, userId: a.userId, source: src, buffer, operation: 'restore', summary: `Restored version ${v}`, projectId: a.projectId });
  await audit({ workspaceId: a.workspaceId, userId: a.userId, action: 'office.version_restore', resourceType: 'file', resourceId: src.id, metadata: { newFileId: saved.file.id, version: saved.version, from: v } });
  return saved;
}

/**
 * Where an agent run may write a new version: the source's project when the run's user owns it, uploaded the file,
 * or is a workspace owner / admin; otherwise the version is kept as the user's own loose file (null).
 */
export async function agentWritableProject(workspaceId: string, userId: string, role: string | null, file: Pick<FileRow, 'projectId' | 'uploadedBy'>): Promise<string | null> {
  if (!file.projectId) return null;
  if (role === 'owner' || role === 'admin' || file.uploadedBy === userId) return file.projectId;
  const [p] = await getDb().select({ ownerId: projects.ownerId }).from(projects).where(eq(projects.id, file.projectId)).limit(1);
  return p?.ownerId === userId ? file.projectId : null;
}
