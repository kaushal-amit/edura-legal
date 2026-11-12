// Phase 8 — G (G15): the unified Library. GET /library/all lists prompts, examples, workflows, custom agents, playbooks
// and templates the caller can see, with practice-area tags; tags on other modules' resources live in
// library_resource_tags. The template store (upload / list / download / delete) is shared with document generation.
import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Res,
  UploadedFile, UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  and, desc, eq, getDb, isNull, libraryItems, libraryResourceTags, libraryTemplates, or, playbooks, users, workflows,
} from '@edura/db';
import {
  LIBRARY_KINDS, LIBRARY_TAGGABLE_KINDS, LIBRARY_TEMPLATE_FORMATS, LIBRARY_TEMPLATE_MAX_BYTES, LibraryAllQuerySchema, LibraryTagSchema,
  LibraryTemplateFieldsSchema, PracticeAreasSchema, UpdateLibraryItemSchema,
  type LibraryAllDTO, type LibraryAllQuery, type LibraryEntryDTO, type LibraryItemDTO, type LibraryKind, type LibraryTaggableKind,
  type LibraryTemplateDTO, type LibraryTemplateFormat,
} from '@edura/shared';
import { z as zod } from 'zod';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, iso } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { UploadSingle, uploadName } from '../common/uploads.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { AgentBuilderService } from '../agent-builder/agent-builder.service.js';
import { ContractsService } from '../contracts/contracts.service.js';

const areas = (list: string[] | undefined | null): string[] =>
  [...new Set((list ?? []).map((t) => t.trim().slice(0, 60)).filter(Boolean))].slice(0, 10);

function parseAreas(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (Array.isArray(v)) return areas(PracticeAreasSchema.parse(v.map(String)));
  } catch { /* comma-separated */ }
  return areas(raw.split(','));
}

const TemplateUpdateSchema = zod.object({
  name: zod.string().trim().min(1).max(200).optional(),
  description: zod.string().trim().max(2000).optional(),
  practiceAreas: PracticeAreasSchema.optional(),
  published: zod.boolean().optional(),
});

@Controller('library')
export class LibraryP8Controller {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly agents: AgentBuilderService,
    private readonly contracts: ContractsService,
  ) {}

  // ───────────── unified "All" view ─────────────

  @Get('all')
  async all(@Auth() auth: AuthContext, @ZQuery(LibraryAllQuerySchema) q: LibraryAllQuery): Promise<LibraryAllDTO> {
    const db = getDb();
    const ws = auth.workspace.id;
    const want = (k: LibraryKind) => q.kind === 'all' || q.kind === k;
    const entries: LibraryEntryDTO[] = [];
    const admin = isAdminRole(auth.role);

    const [items, wfs, agentList, pbs, templates] = await Promise.all([
      want('prompt') || want('example')
        ? db.select({ item: libraryItems, ownerName: users.name }).from(libraryItems).innerJoin(users, eq(users.id, libraryItems.ownerId))
          .where(and(eq(libraryItems.workspaceId, ws), or(eq(libraryItems.ownerId, auth.user.id), eq(libraryItems.published, true)))).orderBy(desc(libraryItems.useCount)).limit(1000)
        : [],
      want('workflow') && auth.role !== 'guest'
        ? db.select().from(workflows).where(or(eq(workflows.workspaceId, ws), isNull(workflows.workspaceId))).orderBy(desc(workflows.updatedAt)).limit(500)
        : [],
      want('agent') && auth.role !== 'guest' ? this.agents.listFor(auth, { scope: 'visible', archived: false }).catch(() => []) : [],
      want('playbook') && auth.role !== 'guest'
        ? db.select().from(playbooks).where(eq(playbooks.workspaceId, ws)).orderBy(desc(playbooks.updatedAt)).limit(500)
        : [],
      want('template') ? ai().listLibraryTemplates(ws, auth.user.id) : [],
    ]);

    for (const { item: i, ownerName } of items) {
      const kind: LibraryKind = i.kind === 'example' ? 'example' : 'prompt';
      if (!want(kind)) continue;
      entries.push({
        kind, id: i.id, title: i.title, description: i.body.slice(0, 300), body: i.body, practiceAreas: i.practiceAreas ?? [], tags: i.tags ?? [],
        ownerName, href: `/library?item=${i.id}`, shared: i.published, useCount: i.useCount, updatedAt: iso(i.createdAt),
        canEdit: i.ownerId === auth.user.id || admin,
      });
    }

    const tagRows = await db.select().from(libraryResourceTags).where(eq(libraryResourceTags.workspaceId, ws));
    const tagsOf = (type: LibraryTaggableKind, id: string) => tagRows.find((t) => t.resourceType === type && t.resourceId === id)?.practiceAreas ?? [];

    for (const w of wfs) {
      const visible = w.workspaceId === null || w.published || w.ownerId === auth.user.id || admin
        || await this.access.workflow(auth, w.id, 'view').then(() => true, () => false);
      if (!visible) continue;
      entries.push({
        kind: 'workflow', id: w.id, title: w.name, description: w.description, practiceAreas: tagsOf('workflow', w.id), tags: [w.category],
        ownerName: w.workspaceId ? null : 'Built-in', href: `/workflows/${w.id}`, shared: w.workspaceId === null || w.published, useCount: 0,
        updatedAt: iso(w.updatedAt), canEdit: !!w.workspaceId && (w.ownerId === auth.user.id || admin),
      });
    }
    for (const a of agentList) {
      entries.push({
        kind: 'agent', id: a.id, title: a.name, description: a.description, practiceAreas: tagsOf('agent', a.id), tags: [`@${a.handle}`],
        ownerName: a.ownerName, href: `/agents/builder/${a.id}`, shared: a.visibility !== 'private', useCount: 0,
        updatedAt: a.updatedAt ?? new Date(0).toISOString(), canEdit: a.ownerId === auth.user.id || admin,
      });
    }
    if (pbs.length) {
      const roles = await this.contracts.memberRoles(auth, pbs.map((p) => p.id));
      for (const p of pbs) {
        const role = roles.get(p.id) ?? null;
        if (!this.contracts.canSeePlaybook(auth, p, role)) continue;
        entries.push({
          kind: 'playbook', id: p.id, title: p.name, description: p.description, practiceAreas: tagsOf('playbook', p.id), tags: [p.contractType],
          ownerName: null, href: `/contracts/playbooks/${p.id}`, shared: p.published, useCount: 0, updatedAt: iso(p.updatedAt),
          canEdit: this.contracts.canEditPlaybook(auth, p, role),
        });
      }
    }
    for (const t of templates) {
      entries.push({
        kind: 'template', id: t.id, title: t.name, description: t.description, practiceAreas: t.practiceAreas, tags: [t.format],
        ownerName: t.ownerName, href: `/api/library/templates/${t.id}/download`, format: t.format, shared: t.published, useCount: t.useCount,
        updatedAt: t.updatedAt, canEdit: t.ownerId === auth.user.id || admin,
      });
    }

    const counts = Object.fromEntries(LIBRARY_KINDS.map((k) => [k, 0])) as Record<LibraryKind, number>;
    for (const e of entries) counts[e.kind]++;
    const practiceAreas = [...new Set(entries.flatMap((e) => e.practiceAreas))].sort((a, b) => a.localeCompare(b));
    const term = q.q?.toLowerCase();
    const pa = q.practiceArea?.toLowerCase();
    const filtered = entries.filter((e) =>
      (!term || e.title.toLowerCase().includes(term) || e.description.toLowerCase().includes(term) || e.tags.some((t) => t.toLowerCase().includes(term)))
      && (!pa || e.practiceAreas.some((x) => x.toLowerCase() === pa)));
    filtered.sort((a, b) => b.useCount - a.useCount || b.updatedAt.localeCompare(a.updatedAt));
    return { entries: filtered.slice(0, q.limit), counts, practiceAreas };
  }

  // ───────────── prompts / examples: edit ─────────────

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateLibraryItemSchema) body: z.infer<typeof UpdateLibraryItemSchema>): Promise<LibraryItemDTO> {
    assertUuid(id, 'Library item');
    const db = getDb();
    const [item] = await db.select().from(libraryItems).where(and(eq(libraryItems.id, id), eq(libraryItems.workspaceId, auth.workspace.id))).limit(1);
    if (!item || (item.ownerId !== auth.user.id && !item.published && !isAdminRole(auth.role))) throw new NotFoundException('Library item not found');
    if (item.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the owner or an admin can change this item');
    const patch: Partial<typeof libraryItems.$inferInsert> = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.body !== undefined) patch.body = body.body;
    if (body.kind !== undefined) patch.kind = body.kind;
    if (body.practiceAreas !== undefined) patch.practiceAreas = areas(body.practiceAreas);
    if (body.published !== undefined) patch.published = body.published;
    const [saved] = Object.keys(patch).length ? await db.update(libraryItems).set(patch).where(eq(libraryItems.id, id)).returning() : [item];
    await this.audit.log(auth, 'library.update', { type: 'library_item', id }, { fields: Object.keys(patch) });
    const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, saved!.ownerId)).limit(1);
    const i = saved!;
    return {
      id: i.id, title: i.title, body: i.body, tags: i.tags ?? [], published: i.published, ownerId: i.ownerId, ownerName: owner?.name ?? '',
      useCount: i.useCount, createdAt: iso(i.createdAt), kind: i.kind === 'example' ? 'example' : 'prompt', practiceAreas: i.practiceAreas ?? [],
    };
  }

  // ───────────── practice-area tags on workflows, agents and playbooks ─────────────

  @Put('tags/:kind/:id')
  async tag(@Auth() auth: AuthContext, @Param('kind') kind: string, @Param('id') id: string, @ZBody(LibraryTagSchema) body: z.infer<typeof LibraryTagSchema>): Promise<{ practiceAreas: string[] }> {
    if (!(LIBRARY_TAGGABLE_KINDS as readonly string[]).includes(kind)) throw new NotFoundException('Unknown library kind');
    assertUuid(id, 'Resource');
    // Tagging changes how the resource is filed for everyone: it needs edit rights on the resource itself.
    if (kind === 'workflow') await this.access.workflow(auth, id, 'edit');
    if (kind === 'agent') await this.agents.require(auth, id, 'edit');
    if (kind === 'playbook') await this.contracts.playbook(auth, id, 'edit');
    const practiceAreas = areas(body.practiceAreas);
    await getDb().insert(libraryResourceTags).values({ workspaceId: auth.workspace.id, resourceType: kind, resourceId: id, practiceAreas, updatedBy: auth.user.id })
      .onConflictDoUpdate({ target: [libraryResourceTags.resourceType, libraryResourceTags.resourceId], set: { practiceAreas, updatedBy: auth.user.id, updatedAt: new Date() } });
    await this.audit.log(auth, 'library.tag', { type: kind, id }, { practiceAreas });
    return { practiceAreas };
  }

  // ───────────── templates (shared with document generation / exports) ─────────────

  @Get('templates')
  async templates(@Auth() auth: AuthContext, @Query('format') format?: string): Promise<LibraryTemplateDTO[]> {
    const f = (LIBRARY_TEMPLATE_FORMATS as readonly string[]).includes(format ?? '') ? format as LibraryTemplateFormat : undefined;
    return ai().listLibraryTemplates(auth.workspace.id, auth.user.id, { format: f });
  }

  /** multipart: `file` (.docx / .xlsx / .pptx, or the template variants) plus name, description, practiceAreas, published. */
  @Post('templates')
  @UseInterceptors(UploadSingle(LIBRARY_TEMPLATE_MAX_BYTES))
  async upload(@Auth() auth: AuthContext, @UploadedFile() file: Express.Multer.File | undefined, @ZBody(LibraryTemplateFieldsSchema) body: z.infer<typeof LibraryTemplateFieldsSchema>): Promise<LibraryTemplateDTO> {
    if (!file) throw new BadRequestException("No file uploaded (multipart field 'file')");
    if (auth.role === 'guest') throw new ForbiddenException('Your role cannot upload templates');
    const published = body.published === 'true';
    if (published && auth.role === 'viewer') throw new ForbiddenException('Viewers cannot publish templates');
    let row;
    try {
      row = await ai().saveLibraryTemplate({
        workspaceId: auth.workspace.id, userId: auth.user.id, fileName: uploadName(file), buffer: file.buffer,
        name: body.name, description: body.description, practiceAreas: parseAreas(body.practiceAreas), published,
      });
    } catch (e) {
      if ((e as Error).name === 'TemplateValidationError') throw new BadRequestException((e as Error).message);
      throw e;
    }
    await this.audit.log(auth, 'library.template_upload', { type: 'library_template', id: row.id }, { name: row.name, format: row.format, sizeBytes: row.sizeBytes, published });
    return ai().toLibraryTemplateDTO(row, auth.user.name);
  }

  @Get('templates/:tid/download')
  async download(@Auth() auth: AuthContext, @Param('tid') tid: string, @Res() res: Response): Promise<void> {
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    const loaded = await ai().loadLibraryTemplate(auth.workspace.id, auth.user.id, tid);
    if (!loaded) throw new NotFoundException('Template not found');
    const [row] = await getDb().select({ mimeType: libraryTemplates.mimeType }).from(libraryTemplates).where(eq(libraryTemplates.id, tid)).limit(1);
    res.setHeader('Content-Type', row?.mimeType ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(loaded.template.fileName));
    res.setHeader('Content-Length', String(loaded.buffer.length));
    res.end(loaded.buffer);
  }

  @Patch('templates/:tid')
  async updateTemplate(@Auth() auth: AuthContext, @Param('tid') tid: string, @ZBody(TemplateUpdateSchema) body: z.infer<typeof TemplateUpdateSchema>): Promise<LibraryTemplateDTO> {
    const row = await ai().findLibraryTemplate(auth.workspace.id, auth.user.id, tid, isAdminRole(auth.role));
    if (!row) throw new NotFoundException('Template not found');
    if (row.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the owner or an admin can change this template');
    const patch: Partial<typeof libraryTemplates.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.practiceAreas !== undefined) patch.practiceAreas = areas(body.practiceAreas);
    if (body.published !== undefined) patch.published = body.published;
    const [saved] = await getDb().update(libraryTemplates).set(patch).where(eq(libraryTemplates.id, row.id)).returning();
    await this.audit.log(auth, 'library.update', { type: 'library_template', id: row.id }, { fields: Object.keys(body) });
    const [owner] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, saved!.ownerId)).limit(1);
    return ai().toLibraryTemplateDTO(saved!, owner?.name ?? '');
  }

  @Delete('templates/:tid')
  @HttpCode(204)
  async deleteTemplate(@Auth() auth: AuthContext, @Param('tid') tid: string): Promise<void> {
    const row = await ai().findLibraryTemplate(auth.workspace.id, auth.user.id, tid, isAdminRole(auth.role));
    if (!row) throw new NotFoundException('Template not found');
    if (row.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the owner or an admin can delete this template');
    await ai().deleteLibraryTemplate(row);
    await this.audit.log(auth, 'library.template_delete', { type: 'library_template', id: row.id }, { name: row.name });
  }
}
