import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Logger, NotFoundException, Param, Post, UnprocessableEntityException,
  UploadedFile, UseInterceptors,
} from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, files, folders, getDb, translations } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  SaveTranslationSchema, TRANSLATION_NOTICE, TranslateFileSchema, TranslateTextSchema, type TranslationDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { DOCX_MIME, iso } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { UploadSingle, uploadName } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';

type Row = typeof translations.$inferSelect;
const MAX_TRANSLATE_BYTES = 25 * 1024 * 1024;

const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || 'document';

/**
 * A7 — translate pasted text or a file with Claude (through callLLM, so DLP and usage limits apply).
 * A .docx is translated paragraph by paragraph and rebuilt with its formatting; other files are translated as
 * text into a new .docx. The original is never overwritten: the output is always a NEW file owned by the
 * caller, downloadable at /files/:id/content and savable to a Vault project. Every result carries a visible
 * machine-translation notice, and the caller must confirm it (`acknowledged`) before anything is translated.
 */
@Controller()
export class TranslateController {
  private readonly logger = new Logger('Translate');

  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async gate(auth: AuthContext): Promise<void> {
    if (!(await ai().isAssistFeatureOn('translate', auth.workspace.id, auth.user.id))) throw new ForbiddenException('Translate is not enabled for your workspace');
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot translate documents');
  }

  private async dto(r: Row): Promise<TranslationDTO> {
    let outputFileName: string | null = null;
    if (r.outputFileId) {
      const [f] = await getDb().select({ name: files.name }).from(files).where(eq(files.id, r.outputFileId)).limit(1);
      outputFileName = f?.name ?? null;
    }
    return {
      id: r.id, kind: r.kind, sourceName: r.sourceName, sourceFileId: r.sourceFileId, sourceLanguage: r.sourceLanguage,
      targetLanguage: r.targetLanguage, text: r.resultText, outputFileId: r.outputFileId, outputFileName,
      paragraphs: r.paragraphs, notice: TRANSLATION_NOTICE, savedFileId: r.savedFileId, createdAt: iso(r.createdAt),
    };
  }

  @Post('translate/text')
  async text(@Auth() auth: AuthContext, @ZBody(TranslateTextSchema) body: z.infer<typeof TranslateTextSchema>): Promise<TranslationDTO> {
    await this.gate(auth);
    const out = await ai().translateText(body.text, {
      workspaceId: auth.workspace.id, userId: auth.user.id, targetLanguage: body.targetLanguage, sourceLanguage: body.sourceLanguage ?? null,
    });
    const [row] = await getDb().insert(translations).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, kind: 'text', sourceName: 'Pasted text',
      sourceLanguage: body.sourceLanguage ?? null, targetLanguage: body.targetLanguage, resultText: out.text, paragraphs: out.paragraphs,
      metadata: { chars: body.text.length, acknowledged: true },
    }).returning();
    await this.audit.log(auth, 'assist.translate', { type: 'translation', id: row!.id }, {
      kind: 'text', targetLanguage: body.targetLanguage, chars: body.text.length, paragraphs: out.paragraphs,
    });
    return this.dto(row!);
  }

  /** multipart: `file` (or `fileId` of a readable file), `targetLanguage`, `sourceLanguage?`, `acknowledged=true`. */
  @Post('translate/file')
  @UseInterceptors(UploadSingle(MAX_TRANSLATE_BYTES))
  async file(
    @Auth() auth: AuthContext, @UploadedFile() upload: Express.Multer.File | undefined, @Body() form: Record<string, unknown>,
  ): Promise<TranslationDTO> {
    await this.gate(auth);
    const parsed = TranslateFileSchema.safeParse({ ...form, fileId: form.fileId || undefined, sourceLanguage: form.sourceLanguage || undefined });
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => (i.path[0] === 'acknowledged' ? 'Confirm that the translation will be reviewed before use' : `${i.path.join('.')}: ${i.message}`)).join('; ');
      throw new BadRequestException(msg);
    }
    const body = parsed.data;
    let name: string; let buffer: Buffer; let sourceFileId: string | null = null;
    if (upload) {
      name = uploadName(upload);
      buffer = upload.buffer;
      await ai().dlpCheckUpload(auth.workspace.id, auth.user.id, name, buffer);
    } else if (body.fileId) {
      const { file } = await this.access.file(auth, body.fileId, 'view');
      if (auth.workspace.settings?.blockDownloadsForViewers && auth.role === 'viewer') throw new ForbiddenException('Downloads are disabled for viewers');
      const content = await retrieval().readFileContent(file.id);
      name = file.name; buffer = content.buffer; sourceFileId = file.id;
    } else {
      throw new BadRequestException("Upload a file (multipart field 'file') or give a fileId");
    }
    const ext = (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
    const ctx = { workspaceId: auth.workspace.id, userId: auth.user.id, targetLanguage: body.targetLanguage, sourceLanguage: body.sourceLanguage ?? null };

    let out: { buffer: Buffer; paragraphs: number; text: string };
    let kind: 'docx' | 'plain';
    try {
      if (ext === 'docx') {
        kind = 'docx';
        out = await ai().translateDocx(buffer, ctx);
      } else {
        kind = 'plain';
        const parsedDoc = await retrieval().parseDocument(buffer, ext);
        if (!parsedDoc.text.trim()) throw new UnprocessableEntityException('No text could be read from this file');
        const t = await ai().translateText(parsedDoc.text, ctx);
        const docx = await ai().markdownToDocx({
          title: `${baseName(name)} (${body.targetLanguage})`,
          markdown: `*${TRANSLATION_NOTICE}*\n\n${t.text.replace(/^(#+|[-*+]|\d+\.)\s/gm, (m) => `\\${m}`)}`,
          citations: [], includeCitations: false,
        });
        out = { buffer: docx, paragraphs: t.paragraphs, text: t.text };
      }
    } catch (err) {
      if ((err as { status?: number }).status) throw err;
      this.logger.warn(`translation failed for ${name}: ${(err as Error).message}`);
      throw new UnprocessableEntityException(`The file could not be translated: ${(err as Error).message}`);
    }

    const outName = `${baseName(name)} (${body.targetLanguage}).docx`;
    const saved = await retrieval().saveUpload({
      workspaceId: auth.workspace.id, userId: auth.user.id, projectId: null, folderId: null, threadId: null,
      name: outName, mimeType: DOCX_MIME, buffer: out.buffer,
    });
    const [row] = await getDb().insert(translations).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, kind, sourceName: name, sourceFileId,
      sourceLanguage: body.sourceLanguage ?? null, targetLanguage: body.targetLanguage,
      resultText: out.text.slice(0, 200_000), outputFileId: saved.id, paragraphs: out.paragraphs,
      metadata: { bytes: buffer.length, acknowledged: true },
    }).returning();
    await this.audit.log(auth, 'assist.translate', { type: 'translation', id: row!.id }, {
      kind, sourceName: name, sourceFileId, outputFileId: saved.id, targetLanguage: body.targetLanguage, paragraphs: out.paragraphs,
    });
    return this.dto(row!);
  }

  @Get('translations')
  async list(@Auth() auth: AuthContext): Promise<TranslationDTO[]> {
    await this.gate(auth);
    const rows = await getDb().select().from(translations)
      .where(and(eq(translations.workspaceId, auth.workspace.id), eq(translations.userId, auth.user.id)))
      .orderBy(desc(translations.createdAt)).limit(20);
    return Promise.all(rows.map((r) => this.dto(r)));
  }

  /** Save the translation into a Vault project as a new file (ingested like any upload). */
  @Post('translations/:id/save')
  async save(
    @Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SaveTranslationSchema) body: z.infer<typeof SaveTranslationSchema>,
  ): Promise<TranslationDTO> {
    await this.gate(auth);
    assertUuid(id, 'Translation');
    const [row] = await getDb().select().from(translations)
      .where(and(eq(translations.id, id), eq(translations.workspaceId, auth.workspace.id), eq(translations.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Translation not found');
    await this.access.project(auth, body.projectId, 'edit');
    if (body.folderId) {
      const [f] = await getDb().select({ id: folders.id }).from(folders).where(and(eq(folders.id, body.folderId), eq(folders.projectId, body.projectId))).limit(1);
      if (!f) throw new NotFoundException('Folder not found in this project');
    }
    let name: string; let buffer: Buffer;
    if (row.outputFileId) {
      const content = await retrieval().readFileContent(row.outputFileId);
      name = content.name; buffer = content.buffer;
    } else {
      name = `Translation (${row.targetLanguage}).docx`;
      buffer = await ai().markdownToDocx({
        title: `Translation (${row.targetLanguage})`, markdown: `*${TRANSLATION_NOTICE}*\n\n${row.resultText ?? ''}`, citations: [], includeCitations: false,
      });
    }
    const saved = await retrieval().saveUpload({
      workspaceId: auth.workspace.id, userId: auth.user.id, projectId: body.projectId, folderId: body.folderId ?? null, threadId: null,
      name, mimeType: DOCX_MIME, buffer,
    });
    await enqueueIngest({ fileId: saved.id }).catch((err: Error) => this.logger.error(`enqueue ingest ${saved.id}: ${err.message}`));
    const [updated] = await getDb().update(translations).set({ savedFileId: saved.id }).where(eq(translations.id, row.id)).returning();
    await this.audit.log(auth, 'assist.translation_save', { type: 'translation', id: row.id }, { projectId: body.projectId, fileId: saved.id });
    return this.dto(updated!);
  }
}
