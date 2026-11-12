import { Controller, ForbiddenException, Get, HttpCode, NotFoundException, ConflictException, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, asc, eq, files, getDb, gridCells, gridColumns, gridRows, messages } from '@edura/db';
import { DOCX_EXPORT_MIME, EXPORT_LABELS, EXPORT_MAX_COLS, EXPORT_MAX_ROWS, EXPORT_MIME, ExportGenerateSchema, mergeDocxFormatting, type Citation, type DocumentExportFormat, type ExportFormat, type ExportTable, type FileDTO } from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { contentDisposition, slugify, toFileDTO } from '../common/mappers.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

/** Phase 8 — F: a table as markdown (grid exports to Word). */
function tableMarkdown(t: ExportTable): string {
  const cell = (v: string | null | undefined) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  return [`| ${t.columns.map(cell).join(' | ')} |`, `|${' --- |'.repeat(t.columns.length)}`, ...t.rows.map((r) => `| ${t.columns.map((_, i) => cell(r[i])).join(' | ')} |`)].join('\n');
}

interface Resolved { title: string; markdown: string; table: ExportTable | null; citations: Citation[]; resource: { type: string; id: string }; what: string }

/**
 * Phase 7 F1: generate .xlsx / .pptx / .pdf from an Assist answer or draft, a review grid, an agent run's output, or
 * content the client holds. `deliver: "download"` streams the file; `deliver: "vault"` stores it in a project and returns the file.
 */
@Controller('exports-p7')
export class ExportsP7Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async assertEnabled(auth: AuthContext): Promise<void> {
    if (!(await ai().featureEnabled(auth.workspace.id, auth.user.id, 'file_generation'))) throw new ForbiddenException('File generation is turned off for your workspace');
  }

  /** The formats this server can produce (the UI builds its "Export as…" menu from this). */
  @Get('formats')
  async formats(@Auth() auth: AuthContext): Promise<{ enabled: boolean; formats: { format: ExportFormat; label: string; mime: string }[] }> {
    const enabled = await ai().featureEnabled(auth.workspace.id, auth.user.id, 'file_generation');
    return { enabled, formats: (Object.keys(EXPORT_LABELS) as ExportFormat[]).map((f) => ({ format: f, label: EXPORT_LABELS[f], mime: EXPORT_MIME[f] })) };
  }

  private async resolve(auth: AuthContext, body: z.infer<typeof ExportGenerateSchema>): Promise<Resolved> {
    const src = body.source;
    const dlp = (t: string, what: string) => ai().dlpFilterExport(auth.workspace.id, auth.user.id, t, what);
    switch (src.kind) {
      case 'message': {
        const { thread } = await this.access.thread(auth, src.threadId, 'view');
        const [m] = await getDb().select().from(messages).where(and(eq(messages.id, src.messageId), eq(messages.threadId, thread.id))).limit(1);
        if (!m || m.role !== 'assistant') throw new NotFoundException('Message not found');
        const text = src.part === 'draft' ? m.draft : m.content;
        if (!text?.trim()) throw new ConflictException(src.part === 'draft' ? 'This message has no draft to export' : 'This message has no content to export');
        return {
          title: (src.part === 'draft' ? m.draftTitle?.trim() : '') || thread.title || 'Assist answer',
          markdown: await dlp(text, 'thread'), table: null, citations: m.citations ?? [], resource: { type: 'thread', id: thread.id }, what: 'message',
        };
      }
      case 'agent_run': {
        const run = await this.access.agentRun(auth, src.runId);
        if (!run.output?.trim()) throw new ConflictException('This run has no output to export yet');
        return {
          title: run.task.split('\n')[0]!.slice(0, 120) || 'Agent output', markdown: await dlp(run.output, 'agent'), table: null,
          citations: run.outputCitations ?? [], resource: { type: 'agent_run', id: run.id }, what: 'agent_run',
        };
      }
      case 'grid': {
        const { grid } = await this.access.grid(auth, src.gridId, 'view');
        const db = getDb();
        const cols = (await db.select().from(gridColumns).where(eq(gridColumns.gridId, grid.id)).orderBy(asc(gridColumns.ordinal))).slice(0, EXPORT_MAX_COLS - 1);
        const rows = await db.select({ id: gridRows.id, name: files.name }).from(gridRows)
          .innerJoin(files, eq(files.id, gridRows.fileId)).where(eq(gridRows.gridId, grid.id)).orderBy(asc(gridRows.ordinal)).limit(EXPORT_MAX_ROWS);
        const cells = await db.select({ rowId: gridCells.rowId, columnId: gridCells.columnId, value: gridCells.value }).from(gridCells).where(eq(gridCells.gridId, grid.id));
        const byKey = new Map(cells.map((c) => [`${c.rowId}:${c.columnId}`, c.value]));
        const table: ExportTable = { title: grid.name.slice(0, 200), columns: ['File', ...cols.map((c) => c.title)], rows: [] };
        for (const r of rows) {
          const line: (string | null)[] = [r.name];
          for (const c of cols) line.push(byKey.get(`${r.id}:${c.id}`) ?? null);
          table.rows.push(line);
        }
        // Export scope of the DLP policy applies to every cell, like the other exports.
        for (const line of table.rows) for (let i = 0; i < line.length; i++) if (line[i]) line[i] = await dlp(line[i]!, 'grid');
        return { title: grid.name, markdown: '', table, citations: [], resource: { type: 'grid', id: grid.id }, what: 'grid' };
      }
      case 'content': {
        const table = src.table ? { ...src.table, rows: await Promise.all(src.table.rows.map((r) => Promise.all(r.map((c) => (c ? dlp(c, 'content') : c))))) } : null;
        return { title: src.title, markdown: src.markdown ? await dlp(src.markdown, 'content') : '', table, citations: [], resource: { type: 'content', id: auth.user.id }, what: 'content' };
      }
    }
  }

  /** Phase 8 — F: Word export with the saved formatting (overridable per request) and a Word template. */
  private async docx(auth: AuthContext, body: z.infer<typeof ExportGenerateSchema>, src: Resolved): Promise<Buffer> {
    const saved = await ai().effectiveExportSettings(auth.workspace.id, auth.user.id);
    const formatting = mergeDocxFormatting(saved.formatting, body.formatting);
    const templateId = body.templateId === undefined ? saved.templateId : body.templateId;
    let template: Buffer | null = null;
    if (templateId) {
      const t = await ai().resolveExportTemplate(auth.workspace.id, auth.user.id, templateId);
      if (!t && body.templateId) throw new NotFoundException('Template not found');
      template = t?.buffer ?? null;
    }
    const markdown = [src.markdown, src.table ? `## ${src.table.title}\n\n${tableMarkdown(src.table)}` : ''].filter((x) => x.trim()).join('\n\n');
    return ai().markdownToDocx({ title: src.title, markdown, citations: src.citations, includeCitations: body.includeCitations, formatting, template });
  }

  @AllowViewer()
  @Post('generate')
  @HttpCode(200)
  async generate(@Auth() auth: AuthContext, @ZBody(ExportGenerateSchema) body: z.infer<typeof ExportGenerateSchema>, @Res() res: Response): Promise<void> {
    await this.assertEnabled(auth);
    if (body.deliver === 'vault') {
      if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Your role cannot add files to the Vault');
      await this.access.project(auth, body.projectId!, 'edit');
    }
    const src = await this.resolve(auth, body);
    if (!src.markdown.trim() && !src.table) throw new ConflictException('There is nothing to export');
    const buffer = body.format === 'docx' ? await this.docx(auth, body, src) : await ai().generateFile(body.format, {
      title: src.title, markdown: src.markdown, table: src.table, citations: src.citations, includeCitations: body.includeCitations,
    });
    const mime = (f: DocumentExportFormat) => (f === 'docx' ? DOCX_EXPORT_MIME : EXPORT_MIME[f]);
    const name = `${slugify(src.title, 'export')}.${body.format}`;
    await this.audit.log(auth, 'export.generate', { type: src.resource.type, id: src.resource.id }, { format: body.format, source: src.what, deliver: body.deliver, bytes: buffer.length });
    if (body.deliver === 'vault') {
      const row = await retrieval().saveUpload({
        workspaceId: auth.workspace.id, userId: auth.user.id, projectId: body.projectId!, name, mimeType: mime(body.format), buffer,
      });
      const { enqueueIngest } = await import('@edura/queue');
      await enqueueIngest({ fileId: row.id }).catch(() => undefined);
      const dto: FileDTO = toFileDTO(row);
      res.status(200).json(dto);
      return;
    }
    res.setHeader('Content-Type', mime(body.format));
    res.setHeader('Content-Disposition', contentDisposition(name));
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }
}
