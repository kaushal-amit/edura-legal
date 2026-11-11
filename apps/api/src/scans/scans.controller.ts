import {
  BadRequestException, Controller, HttpCode, Logger, Post, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { eq, files, getDb, projects } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  SCAN_MAX_PAGES, SCAN_MAX_PAGE_BYTES, ScanCreateSchema, type FileDTO, type ScanCreateInput,
} from '@edura/shared';
import { ai, retrieval } from '../common/lazy.js';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { toFileDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { buildScanPdf, sniffScanImage, type ScanPageImage } from './scan-pdf.js';

/** Pages transcribed at once (each page is one model call). */
const TRANSCRIBE_CONCURRENCY = 4;

/** Runs `fn` over `items` with at most `limit` in flight. Results keep the input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** A filename that is safe on every platform, from the user's title. */
export function scanFileName(title: string): string {
  // eslint-disable-next-line no-control-regex
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `${base || 'Scan'}.pdf`;
}

@Controller('scans')
export class ScansController {
  private readonly logger = new Logger('Scans');

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  /**
   * POST /api/scans (multipart): `pages` (1 to 20 JPEG or PNG images, 10 MB each), `title`, and exactly one
   * destination: `projectId` (edit access to the project) or `threadId` (edit access to the thread).
   * Transcribes each page, builds a PDF, stores it with `metadata.ocrPages`, and enqueues ingest.
   */
  @Post()
  @HttpCode(201)
  @UseInterceptors(FilesInterceptor('pages', SCAN_MAX_PAGES, {
    storage: memoryStorage(),
    limits: { fileSize: SCAN_MAX_PAGE_BYTES, files: SCAN_MAX_PAGES },
  }))
  async create(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @ZBody(ScanCreateSchema) body: ScanCreateInput,
  ): Promise<FileDTO> {
    const pages = this.checkPages(uploaded ?? []);

    // Access is checked before any page is sent to the model.
    let projectId: string | null = null;
    let threadId: string | null = null;
    if (body.projectId) {
      await this.access.project(auth, body.projectId, 'edit');
      projectId = body.projectId;
    } else {
      await this.access.thread(auth, body.threadId!, 'edit');
      threadId = body.threadId!;
    }

    const allowed = auth.workspace.settings?.allowedModelTiers;
    const texts = await mapLimit(pages, TRANSCRIBE_CONCURRENCY, (p, i) => ai().transcribeScanPage({
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      allowedModelTiers: allowed,
      image: p.buffer,
      mimeType: p.mimeType,
      pageNumber: i + 1,
      title: body.title,
    }));

    const pdf = await buildScanPdf(pages, body.title);
    const row = await retrieval().saveUpload({
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      projectId,
      threadId,
      name: scanFileName(body.title),
      mimeType: 'application/pdf',
      buffer: pdf,
    });
    // Retrieval reads metadata.ocrPages as the text, so the transcript is searchable without re-OCR.
    // Written before ingest is enqueued, so the worker always sees it.
    const [saved] = await getDb().update(files).set({
      pageCount: pages.length,
      metadata: { scanned: true, pageCount: pages.length, scanTitle: body.title, ocrPages: texts },
    }).where(eq(files.id, row.id)).returning();
    if (projectId) await getDb().update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));

    try {
      await enqueueIngest({ fileId: row.id });
    } catch (err) {
      this.logger.error(`failed to enqueue ingest for ${row.id}: ${(err as Error).message}`);
    }
    await this.audit.log(auth, 'scan.create', { type: 'file', id: row.id }, {
      pageCount: pages.length, title: body.title, projectId, threadId, sizeBytes: pdf.length,
    });
    return toFileDTO(saved ?? row);
  }

  /** Validates the page images. The content is sniffed, so the client's content type is not trusted. */
  private checkPages(uploaded: Express.Multer.File[]): ScanPageImage[] {
    if (uploaded.length === 0) throw new BadRequestException("Add at least one page (multipart field 'pages')");
    if (uploaded.length > SCAN_MAX_PAGES) throw new BadRequestException(`A scan takes at most ${SCAN_MAX_PAGES} pages`);
    return uploaded.map((f, i) => {
      if (f.size <= 0) throw new BadRequestException(`Page ${i + 1} is empty`);
      const mimeType = sniffScanImage(f.buffer);
      if (!mimeType) throw new BadRequestException(`Page ${i + 1} is not a JPEG or PNG image`);
      return { buffer: f.buffer, mimeType };
    });
  }
}
