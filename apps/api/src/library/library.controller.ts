import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post,
  Query, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import Papa from 'papaparse';
import type { z } from 'zod';
import { and, desc, eq, getDb, ilike, libraryItems, or, sql, users } from '@edura/db';
import { CreateLibraryItemSchema, type LibraryItemDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { UploadSingle } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';

const MAX_IMPORT_ROWS = 500;
type ItemRow = typeof libraryItems.$inferSelect;

const dto = (i: ItemRow, ownerName: string): LibraryItemDTO => ({
  id: i.id, title: i.title, body: i.body, tags: i.tags ?? [], published: i.published, ownerId: i.ownerId,
  ownerName, useCount: i.useCount, createdAt: iso(i.createdAt),
  kind: i.kind === 'example' ? 'example' : 'prompt', practiceAreas: i.practiceAreas ?? [], // Phase 8 — G
});

@Controller('library')
export class LibraryController {
  constructor(private readonly audit: AuditService) {}

  /** Own items + items published to the workspace. */
  @Get()
  async list(@Auth() auth: AuthContext, @Query('q') q?: string, @Query('tag') tag?: string): Promise<LibraryItemDTO[]> {
    const term = typeof q === 'string' ? q.trim() : '';
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    const tagTerm = typeof tag === 'string' ? tag.trim() : '';
    const rows = await getDb().select({ item: libraryItems, ownerName: users.name }).from(libraryItems)
      .innerJoin(users, eq(users.id, libraryItems.ownerId))
      .where(and(
        eq(libraryItems.workspaceId, auth.workspace.id),
        or(eq(libraryItems.ownerId, auth.user.id), eq(libraryItems.published, true)),
        term ? or(ilike(libraryItems.title, like), ilike(libraryItems.body, like)) : undefined,
        tagTerm ? sql`${libraryItems.tags} @> ${JSON.stringify([tagTerm])}::jsonb` : undefined,
      ))
      .orderBy(desc(libraryItems.useCount), desc(libraryItems.createdAt))
      .limit(1000);
    return rows.map((r) => dto(r.item, r.ownerName));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateLibraryItemSchema) body: z.infer<typeof CreateLibraryItemSchema>): Promise<LibraryItemDTO> {
    const [item] = await getDb().insert(libraryItems).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, title: body.title.trim(), body: body.body,
      tags: normalizeTags(body.tags), published: body.published,
      kind: body.kind, practiceAreas: normalizeTags(body.practiceAreas), // Phase 8 — G
    }).returning();
    await this.audit.log(auth, 'library.create', { type: 'library_item', id: item!.id }, { title: item!.title, published: item!.published });
    return dto(item!, auth.user.name);
  }

  /** CSV with a header row: title, body, tags (tags separated by ';' or '|'). At most 500 rows. */
  @Post('import')
  @HttpCode(200)
  @UseInterceptors(UploadSingle())
  async import(@Auth() auth: AuthContext, @UploadedFile() file?: Express.Multer.File): Promise<{ imported: number }> {
    if (!file) throw new BadRequestException("No file uploaded (multipart field 'file')");
    const text = file.buffer.toString('utf8').replace(/^﻿/, '');
    const parsed = Papa.parse<Record<string, string>>(text, {
      header: true, skipEmptyLines: 'greedy', transformHeader: (h) => h.trim().toLowerCase(),
    });
    const fields = parsed.meta.fields ?? [];
    if (!fields.includes('title') || !fields.includes('body')) {
      throw new BadRequestException("CSV must have a header row with 'title' and 'body' columns (and optionally 'tags')");
    }
    const rows = parsed.data.filter((r) => (r.title ?? '').trim() && (r.body ?? '').trim());
    if (rows.length === 0) throw new BadRequestException('The CSV contains no rows with both a title and a body');
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(`The CSV has ${rows.length} rows; at most ${MAX_IMPORT_ROWS} can be imported at once`);
    }
    const values = rows.map((r) => ({
      workspaceId: auth.workspace.id, ownerId: auth.user.id,
      title: r.title!.trim().slice(0, 200), body: r.body!.trim().slice(0, 20_000),
      tags: normalizeTags((r.tags ?? '').split(/[;|]/)),
    }));
    await getDb().insert(libraryItems).values(values);
    await this.audit.log(auth, 'library.create', null, { op: 'import', imported: values.length, skipped: parsed.data.length - rows.length });
    return { imported: values.length };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const item = await this.find(auth, id);
    if (item.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the owner or an admin can delete this item');
    await getDb().delete(libraryItems).where(eq(libraryItems.id, id));
    await this.audit.log(auth, 'library.delete', { type: 'library_item', id }, { title: item.title });
  }

  /** Usage counter only (no content change), so viewers may call it and it is not audited. */
  @Post(':id/use')
  @AllowViewer()
  @HttpCode(204)
  async use(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await this.find(auth, id);
    await getDb().update(libraryItems).set({ useCount: sql`${libraryItems.useCount} + 1` }).where(eq(libraryItems.id, id));
  }

  /** An item the caller can see: own or published (admins: any in the workspace). */
  private async find(auth: AuthContext, id: string): Promise<ItemRow> {
    assertUuid(id, 'Library item');
    const [item] = await getDb().select().from(libraryItems)
      .where(and(eq(libraryItems.id, id), eq(libraryItems.workspaceId, auth.workspace.id))).limit(1);
    if (!item || (item.ownerId !== auth.user.id && !item.published && !isAdminRole(auth.role))) {
      throw new NotFoundException('Library item not found');
    }
    return item;
  }
}

export function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
}
