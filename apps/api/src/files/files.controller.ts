import {
  Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { and, chunks, eq, files, getDb } from '@edura/db';
import { assertNotRestrictedViewer } from '../vault-p7/controls.js';
import type { ChunkDTO, FileDTO, FileTextDTO } from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { contentDisposition, toFileDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';

@Controller('files')
export class FilesController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<FileDTO> {
    const { file } = await this.access.file(auth, id, 'view');
    return toFileDTO(file);
  }

  @Get(':id/text')
  async text(@Auth() auth: AuthContext, @Param('id') id: string): Promise<FileTextDTO> {
    const { file } = await this.access.file(auth, id, 'view');
    const text = await retrieval().getFileText(id);
    if (!text) throw new NotFoundException('Text is not available for this file yet');
    return { fileId: file.id, name: file.name, text: text.text, pages: text.pages ?? [] };
  }

  @Get(':id/chunks/:chunkId')
  async chunk(@Auth() auth: AuthContext, @Param('id') id: string, @Param('chunkId') chunkId: string): Promise<ChunkDTO> {
    await this.access.file(auth, id, 'view');
    assertUuid(chunkId, 'Chunk');
    const [c] = await getDb().select({
      id: chunks.id, fileId: chunks.fileId, text: chunks.text, page: chunks.page, section: chunks.section,
      charStart: chunks.charStart, charEnd: chunks.charEnd,
    }).from(chunks).where(and(eq(chunks.id, chunkId), eq(chunks.fileId, id))).limit(1);
    if (!c) throw new NotFoundException('Chunk not found');
    return c;
  }

  /** Original bytes (decrypted). Audited; optionally blocked for viewers by workspace policy. */
  @Get(':id/content')
  async content(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const { file, permission } = await this.access.file(auth, id, 'view');
    await assertNotRestrictedViewer(file, permission); // Phase 7 — C: per-project view-only restriction
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
    const content = await retrieval().readFileContent(id);
    await this.audit.log(auth, 'file.download', { type: 'file', id }, { name: file.name, sizeBytes: file.sizeBytes });
    res.setHeader('Content-Type', content.mimeType || file.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(content.name || file.name));
    res.setHeader('Content-Length', String(content.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(content.buffer);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { file } = await this.access.file(auth, id, 'edit');
    // Phase 7 — C: Vault files go to the recycle bin; loose thread uploads are removed outright.
    if (file.projectId) {
      await getDb().update(files).set({ deletedAt: new Date(), deletedBy: auth.user.id }).where(eq(files.id, id));
    } else {
      await retrieval().deleteFile(id);
    }
    await this.audit.log(auth, 'file.delete', { type: 'file', id }, { name: file.name, projectId: file.projectId, recycled: !!file.projectId });
  }
}
