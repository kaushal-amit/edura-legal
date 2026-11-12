// Phase 8 — F: saved export formatting and Word templates, and the request context that lets every .docx export
// (Assist answers, drafts, agent outputs, research reports, chronologies, translations, memos) pick them up
// without each caller passing them: the API runs each request inside `withExportContext` (a global interceptor of
// OfficeP8Module), and markdownToDocx reads the context when the caller gave no explicit formatting.
import { AsyncLocalStorage } from 'node:async_hooks';
import { and, eq, exportPreferences, exportTemplates, files, getDb, isNull, or } from '@edura/db';
import { readFileContent } from '@edura/retrieval';
import { loadLibraryTemplate, markLibraryTemplateUsed } from '../library-p8.js';
import {
  DEFAULT_DOCX_FORMATTING, DocxFormattingPatchSchema, mergeDocxFormatting,
  type DocxFormatting, type DocxFormattingPatch,
} from '@edura/shared';

export interface ExportContext { workspaceId: string; userId: string }

/** One store per process, shared with the API interceptor through a global symbol (the API loads @edura/ai lazily). */
const KEY = Symbol.for('edura.exportContext');
export function exportContextStore(): AsyncLocalStorage<ExportContext> {
  const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<ExportContext> | undefined>;
  return (g[KEY] ??= new AsyncLocalStorage<ExportContext>());
}
export function withExportContext<T>(ctx: ExportContext, fn: () => T): T { return exportContextStore().run(ctx, fn); }
export function currentExportContext(): ExportContext | undefined { return exportContextStore().getStore(); }

type PrefRow = typeof exportPreferences.$inferSelect;

export async function exportPreferenceRows(workspaceId: string, userId: string): Promise<{ workspace: PrefRow | null; user: PrefRow | null }> {
  const rows = await getDb().select().from(exportPreferences)
    .where(and(eq(exportPreferences.workspaceId, workspaceId), or(eq(exportPreferences.ownerKey, 'workspace'), eq(exportPreferences.ownerKey, userId))));
  return { workspace: rows.find((r) => r.ownerKey === 'workspace') ?? null, user: rows.find((r) => r.ownerKey === userId) ?? null };
}

const patchOf = (r: PrefRow | null): DocxFormattingPatch => {
  const p = DocxFormattingPatchSchema.safeParse(r?.formatting ?? {});
  return p.success ? p.data : {};
};

/** Effective formatting and template for a user: built-in defaults, then the workspace's, then their own. */
export async function effectiveExportSettings(workspaceId: string, userId: string): Promise<{
  formatting: DocxFormatting; templateId: string | null; workspace: PrefRow | null; user: PrefRow | null;
}> {
  const { workspace, user } = await exportPreferenceRows(workspaceId, userId);
  return {
    formatting: mergeDocxFormatting(DEFAULT_DOCX_FORMATTING, patchOf(workspace), patchOf(user)),
    templateId: user?.templateId ?? workspace?.templateId ?? null,
    workspace, user,
  };
}

export interface ResolvedTemplate { id: string; name: string; buffer: Buffer; store: 'office' | 'library' }

/**
 * A Word template the user may use: one of this module's uploads (their own or shared), or a .docx template of the
 * Library template store (agent G's `library_templates`: published or their own).
 */
export async function resolveExportTemplate(workspaceId: string, userId: string, templateId: string): Promise<ResolvedTemplate | null> {
  const db = getDb();
  const [own] = await db.select({ t: exportTemplates, fileDeleted: files.deletedAt }).from(exportTemplates)
    .innerJoin(files, eq(files.id, exportTemplates.fileId))
    .where(and(eq(exportTemplates.id, templateId), eq(exportTemplates.workspaceId, workspaceId), or(eq(exportTemplates.ownerId, userId), eq(exportTemplates.shared, true)), isNull(files.deletedAt))).limit(1);
  if (own) return { id: own.t.id, name: own.t.name, buffer: (await readFileContent(own.t.fileId)).buffer, store: 'office' };
  // The Library template store (agent G): own or published .docx templates.
  const lib = await loadLibraryTemplate(workspaceId, userId, templateId).catch(() => null);
  if (!lib || lib.template.format !== 'docx') return null;
  await markLibraryTemplateUsed(lib.template.id).catch(() => undefined);
  return { id: lib.template.id, name: lib.template.name, buffer: lib.buffer, store: 'library' };
}

/** Formatting and template buffer for the current request's user (used by markdownToDocx). Never throws. */
export async function exportDefaultsFor(ctx: ExportContext | undefined): Promise<{ formatting: DocxFormatting; template: Buffer | null }> {
  if (!ctx) return { formatting: DEFAULT_DOCX_FORMATTING, template: null };
  try {
    const s = await effectiveExportSettings(ctx.workspaceId, ctx.userId);
    const tpl = s.templateId ? await resolveExportTemplate(ctx.workspaceId, ctx.userId, s.templateId).catch(() => null) : null;
    return { formatting: s.formatting, template: tpl?.buffer ?? null };
  } catch (err) {
    console.warn('[ai] export preferences unavailable:', err instanceof Error ? err.message : err);
    return { formatting: DEFAULT_DOCX_FORMATTING, template: null };
  }
}
