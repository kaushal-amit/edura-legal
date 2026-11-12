import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Patch, Post, Query,
  Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  and, asc, chronologies, chronologyIssues, chronologySources, desc, entities, eq, factEntities, factIssues, facts, files, getDb, gte,
  ilike, inArray, inconsistencies, lt, matterFactDependents, matters, sql, isNull } from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  AddChronologySourcesSchema, BulkChronologyFactsSchema, CHRONOLOGY_DRAFT_LABELS, CHRONOLOGY_INCONSISTENCY_STATUSES,
  ChronologyFactsQuerySchema, CreateChronologyDraftSchema, CreateChronologyEntitySchema, CreateChronologyFactSchema,
  CreateChronologyIssueSchema, CreateChronologySchema, formatChronologyDate, MergeChronologyEntitiesSchema, ShareSchema,
  UpdateChronologyEntitySchema, UpdateChronologyFactSchema, UpdateChronologyInconsistencySchema, UpdateChronologyIssueSchema,
  UpdateChronologySchema,
  type ChronologyDetailDTO, type ChronologyDraftDTO, type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyFactsQuery,
  type ChronologyInconsistencyDTO, type ChronologyIssueDTO, type ChronologySourceDTO, type ChronologySummaryDTO, type Citation,
} from '@edura/shared';
import { AccessService, assertUuid, type Permission } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, DOCX_MIME, slugify } from '../common/mappers.js';
import { wallScreenedIds } from '../common/screening.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  ChronologiesService, draftsOf, factsVersionOf, toDraftDTO, toInconsistencyDTO, type ChronologyRow, type StoredDraft,
} from './chronologies.service.js';

const MAX_LIST = 500;
const MAX_SOURCES = 500;
const MAX_FACTS = 10_000;
const MAX_DRAFTS = 30;

const DOC_CONTEXT = 'chronology';
const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

@Controller('chronologies')
export class ChronologiesController {
  private readonly logger = new Logger('Chronologies');

  constructor(
    private readonly svc: ChronologiesService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async reload(id: string, permission: Permission): Promise<ChronologyDetailDTO> {
    const [c] = await getDb().select().from(chronologies).where(eq(chronologies.id, id));
    if (!c) throw new NotFoundException('Chronology not found');
    return this.svc.detail(c, permission);
  }

  private async publish(id: string, event: Record<string, unknown>) {
    await publish(channel.chronology(id), { chronologyId: id, ...event }).catch(() => undefined);
  }

  /** Matter / project targets: the caller must be able to read them; a matter's project is used when no project is given. */
  private async targets(auth: AuthContext, projectId?: string | null, matterId?: string | null): Promise<{ projectId: string | null; matterId: string | null }> {
    let project = projectId ?? null;
    if (project) await this.access.project(auth, project, 'view');
    let matter: string | null = null;
    if (matterId) {
      assertUuid(matterId, 'Matter');
      const [m] = await getDb().select().from(matters).where(and(eq(matters.id, matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
      if (!m) throw new NotFoundException('Matter not found');
      await this.access.resource(auth, 'matter', m.id, m.ownerId, 'view', 'Matter');
      matter = m.id;
      if (!project && m.projectId && projectId === undefined) {
        const ok = await this.access.project(auth, m.projectId, 'view').then(() => true).catch(() => false);
        if (ok) project = m.projectId;
      }
    }
    return { projectId: project, matterId: matter };
  }

  /** Adds readable files as pending sources; returns the file ids that were added or reset. */
  private async addSources(auth: AuthContext, chronologyId: string, body: { fileIds?: string[]; projectId?: string }): Promise<string[]> {
    const db = getDb();
    const ids = new Set<string>();
    for (const fileId of new Set(body.fileIds ?? [])) {
      const { file } = await this.access.file(auth, fileId, 'view');
      if (file.status === 'failed') throw new BadRequestException(`${file.name} could not be processed and cannot be used as a source`);
      ids.add(file.id);
    }
    if (body.projectId) {
      await this.access.project(auth, body.projectId, 'view');
      const rows = await db.select({ id: files.id }).from(files)
        .where(and(eq(files.projectId, body.projectId), eq(files.workspaceId, auth.workspace.id), eq(files.status, 'ready'), isNull(files.deletedAt)));
      rows.forEach((r) => ids.add(r.id));
    }
    if (!ids.size) return [];
    const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(chronologySources).where(eq(chronologySources.chronologyId, chronologyId));
    if (Number(n) + ids.size > MAX_SOURCES) throw new BadRequestException(`A chronology can have at most ${MAX_SOURCES} sources`);
    const list = [...ids];
    await db.insert(chronologySources).values(list.map((fileId) => ({ chronologyId, fileId }))).onConflictDoNothing();
    // Re-adding a failed source retries it.
    await db.update(chronologySources).set({ status: 'pending', error: null })
      .where(and(eq(chronologySources.chronologyId, chronologyId), inArray(chronologySources.fileId, list), eq(chronologySources.status, 'failed')));
    return list;
  }

  /** Enqueues extraction of pending sources (sources whose file failed to ingest are marked failed). */
  private async startExtraction(auth: AuthContext, chronologyId: string, fileIds?: string[]): Promise<{ queued: number }> {
    const db = getDb();
    const pending = await db.select({ fileId: chronologySources.fileId, fileStatus: files.status, error: files.error }).from(chronologySources)
      .innerJoin(files, eq(files.id, chronologySources.fileId))
      .where(and(
        eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.status, 'pending'),
        ...(fileIds?.length ? [inArray(chronologySources.fileId, fileIds)] : []),
      ));
    const broken = pending.filter((p) => p.fileStatus === 'failed');
    for (const b of broken) {
      await db.update(chronologySources).set({ status: 'failed', error: `The file could not be processed${b.error ? `: ${b.error}` : ''}` })
        .where(and(eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.fileId, b.fileId)));
    }
    const queued = pending.filter((p) => p.fileStatus !== 'failed').map((p) => p.fileId);
    if (!queued.length) return { queued: 0 };
    await db.update(chronologies).set({ status: 'extracting', error: null, updatedAt: new Date() }).where(eq(chronologies.id, chronologyId));
    await this.svc.dispatch({ chronologyId, action: 'extract', fileIds: queued });
    await this.publish(chronologyId, { type: 'chronology.status', status: 'extracting', error: null });
    await this.audit.log(auth, 'chronology.extract', { type: DOC_CONTEXT, id: chronologyId }, { files: queued.length, failed: broken.length });
    return { queued: queued.length };
  }

  // ───────────────────────── Chronologies ─────────────────────────

  @Get()
  async list(@Auth() auth: AuthContext, @Query('matterId') matterId?: string, @Query('projectId') projectId?: string, @Query('q') q?: string): Promise<ChronologySummaryDTO[]> {
    const conds = [eq(chronologies.workspaceId, auth.workspace.id)];
    if (matterId) conds.push(eq(chronologies.matterId, assertUuid(matterId, 'Matter')));
    if (projectId) conds.push(eq(chronologies.projectId, assertUuid(projectId, 'Project')));
    if (q?.trim()) conds.push(ilike(chronologies.name, `%${q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`));
    const screened = await wallScreenedIds(auth, 'chronology');
    const rows = (await getDb().select().from(chronologies).where(and(...conds)).orderBy(desc(chronologies.updatedAt)).limit(MAX_LIST))
      .filter((c) => !screened.has(c.id));
    return this.svc.summaries(await this.svc.visible(auth, rows));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateChronologySchema) body: z.infer<typeof CreateChronologySchema>): Promise<ChronologyDetailDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot create chronologies');
    const t = await this.targets(auth, body.projectId, body.matterId);
    const [c] = await getDb().insert(chronologies).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name, description: body.description, perspective: body.perspective,
      matterId: t.matterId, projectId: t.projectId, status: 'idle', metadata: { factsVersion: 0, drafts: [] },
    }).returning();
    await this.audit.log(auth, 'chronology.create', { type: DOC_CONTEXT, id: c!.id }, { name: c!.name, matterId: t.matterId, projectId: t.projectId });
    if (body.fileIds?.length) {
      try {
        const added = await this.addSources(auth, c!.id, { fileIds: body.fileIds });
        if (added.length && body.extract !== false) await this.startExtraction(auth, c!.id);
      } catch (e) {
        // Roll back the empty chronology so a bad file id does not leave a stray row.
        await getDb().delete(chronologies).where(eq(chronologies.id, c!.id));
        throw e;
      }
    }
    return this.reload(c!.id, 'owner');
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ChronologyDetailDTO> {
    const { chronology, permission } = await this.svc.chronology(auth, id, 'view');
    return this.svc.detail(chronology, permission);
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateChronologySchema) body: z.infer<typeof UpdateChronologySchema>): Promise<ChronologyDetailDTO> {
    const { chronology, permission } = await this.svc.chronology(auth, id, 'edit');
    const patch: Partial<ChronologyRow> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.perspective !== undefined) patch.perspective = body.perspective;
    if (body.matterId !== undefined || body.projectId !== undefined) {
      const t = await this.targets(auth, body.projectId === undefined ? chronology.projectId : body.projectId, body.matterId === undefined ? chronology.matterId : body.matterId);
      if (body.matterId !== undefined) patch.matterId = t.matterId;
      if (body.projectId !== undefined) patch.projectId = t.projectId;
    }
    await getDb().update(chronologies).set(patch).where(eq(chronologies.id, id));
    // Phase 8 - H: attaching or detaching a matter changes both matters' fact records.
    if (patch.matterId !== undefined && patch.matterId !== chronology.matterId) {
      await this.svc.syncMatter(null, chronology.matterId);
      await this.svc.syncMatter(null, patch.matterId);
    }
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { fields: Object.keys(body) });
    return this.reload(id, permission);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { chronology } = await this.svc.chronology(auth, id, 'owner');
    await getDb().delete(chronologies).where(eq(chronologies.id, id));
    await this.svc.syncMatter(null, chronology.matterId); // Phase 8 - H
    await this.audit.log(auth, 'chronology.delete', { type: DOC_CONTEXT, id }, { name: chronology.name });
  }

  @Post(':id/share')
  @HttpCode(204)
  async share(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ShareSchema) body: z.infer<typeof ShareSchema>): Promise<void> {
    await this.svc.chronology(auth, id, 'owner');
    const target = await this.access.share(auth, 'chronology', id, body.email, body.permission);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { sharedWith: target.id, permission: body.permission });
  }

  @Get(':id/events')
  async events(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.svc.chronology(auth, id, 'view');
    await this.sse.relay(req, res, channel.chronology(id), { recheck: (a) => this.svc.chronology(a, id, 'view').then(() => true) });
  }

  // ───────────────────────── Sources ─────────────────────────

  @Get(':id/sources')
  async listSources(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ChronologySourceDTO[]> {
    await this.svc.chronology(auth, id, 'view');
    return this.svc.sources(id);
  }

  @Post(':id/sources')
  async postSources(
    @Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AddChronologySourcesSchema) body: z.infer<typeof AddChronologySourcesSchema>,
  ): Promise<{ added: number; queued: number; sources: ChronologySourceDTO[] }> {
    await this.svc.chronology(auth, id, 'edit');
    const added = await this.addSources(auth, id, body);
    await this.svc.touch(id);
    if (added.length) await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { sourcesAdded: added.length, projectId: body.projectId ?? null });
    const queued = added.length && body.extract ? (await this.startExtraction(auth, id, added)).queued : 0;
    return { added: added.length, queued, sources: await this.svc.sources(id) };
  }

  /** Removes the file from the record: facts only it supports are deleted; facts also sourced elsewhere keep their other citations. */
  @Delete(':id/sources/:fileId')
  @HttpCode(204)
  async removeSource(@Auth() auth: AuthContext, @Param('id') id: string, @Param('fileId') fileId: string): Promise<void> {
    await this.svc.chronology(auth, id, 'edit');
    assertUuid(fileId, 'Source');
    const db = getDb();
    const [src] = await db.select().from(chronologySources).where(and(eq(chronologySources.chronologyId, id), eq(chronologySources.fileId, fileId)));
    if (!src) throw new NotFoundException('Source not found');
    const rows = await db.select().from(facts).where(eq(facts.chronologyId, id));
    const removed: string[] = [];
    let repointed = 0;
    for (const f of rows) {
      const cites = f.citations ?? [];
      const own = cites.filter((c) => c.target.kind === 'file' && c.target.fileId === fileId);
      if (f.sourceFileId !== fileId && !own.length) continue;
      const rest = cites.filter((c) => !(c.target.kind === 'file' && c.target.fileId === fileId)).map((c, i) => ({ ...c, index: i + 1 }));
      if (!rest.length && f.origin === 'ai') { removed.push(f.id); continue; }
      const next = rest.find((c) => c.target.kind === 'file');
      await db.update(facts).set({
        citations: rest,
        sourceFileId: f.sourceFileId === fileId ? (next?.target.kind === 'file' ? next.target.fileId : null) : f.sourceFileId,
        updatedAt: new Date(),
      }).where(eq(facts.id, f.id));
      repointed++;
    }
    if (removed.length) {
      for (let i = 0; i < removed.length; i += 500) await db.delete(facts).where(inArray(facts.id, removed.slice(i, i + 500)));
      // Inconsistencies lose the deleted facts; those left with nothing to compare are deleted.
      const incs = await db.select().from(inconsistencies).where(eq(inconsistencies.chronologyId, id));
      const gone = new Set(removed);
      for (const inc of incs) {
        const left = (inc.factIds ?? []).filter((x) => !gone.has(x));
        if (left.length === (inc.factIds ?? []).length) continue;
        if (left.length < Math.min(2, (inc.factIds ?? []).length)) await db.delete(inconsistencies).where(eq(inconsistencies.id, inc.id));
        else await db.update(inconsistencies).set({ factIds: left, updatedAt: new Date() }).where(eq(inconsistencies.id, inc.id));
      }
    }
    await db.delete(chronologySources).where(and(eq(chronologySources.chronologyId, id), eq(chronologySources.fileId, fileId)));
    if (removed.length || repointed) await this.svc.bump(id); else await this.svc.touch(id);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { sourceRemoved: fileId, factsDeleted: removed.length, factsUpdated: repointed });
  }

  @Post(':id/extract')
  @HttpCode(202)
  async extract(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: number }> {
    await this.svc.chronology(auth, id, 'edit');
    const out = await this.startExtraction(auth, id);
    if (!out.queued) throw new BadRequestException('There are no pending sources to extract. Add files first.');
    return out;
  }

  @Post(':id/analyze')
  @HttpCode(202)
  async analyze(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: true }> {
    const { chronology } = await this.svc.chronology(auth, id, 'edit');
    if (chronology.status === 'extracting') throw new BadRequestException('Extraction is still running; analysis follows automatically');
    const [{ n } = { n: 0 }] = await getDb().select({ n: sql<number>`count(*)::int` }).from(facts).where(eq(facts.chronologyId, id));
    if (!Number(n)) throw new BadRequestException('The chronology has no facts to analyse yet');
    await getDb().update(chronologies).set({ status: 'analyzing', updatedAt: new Date() }).where(eq(chronologies.id, id));
    await this.svc.dispatch({ chronologyId: id, action: 'analyze' });
    await this.publish(id, { type: 'chronology.status', status: 'analyzing', error: chronology.error });
    await this.audit.log(auth, 'chronology.extract', { type: DOC_CONTEXT, id }, { analyze: true });
    return { queued: true };
  }

  // ───────────────────────── Facts ─────────────────────────

  private async queryFacts(chronologyId: string, q: ChronologyFactsQuery): Promise<ChronologyFactDTO[]> {
    const conds = [eq(facts.chronologyId, chronologyId)];
    if (q.status) conds.push(eq(facts.status, q.status));
    if (q.significance) conds.push(eq(facts.significance, q.significance));
    if (q.sourceFileId) conds.push(eq(facts.sourceFileId, q.sourceFileId));
    if (q.q?.trim()) conds.push(ilike(facts.description, `%${q.q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`));
    if (q.from) conds.push(gte(facts.dateStart, new Date(`${q.from}T00:00:00Z`)));
    if (q.to) conds.push(lt(facts.dateStart, new Date(new Date(`${q.to}T00:00:00Z`).getTime() + 86_400_000)));
    if (q.entityId) conds.push(inArray(facts.id, getDb().select({ id: factEntities.factId }).from(factEntities).where(eq(factEntities.entityId, q.entityId))));
    if (q.issueId) conds.push(inArray(facts.id, getDb().select({ id: factIssues.factId }).from(factIssues).where(eq(factIssues.issueId, q.issueId))));
    const rows = await getDb().select().from(facts).where(and(...conds))
      .orderBy(sql`${facts.dateStart} asc nulls last`, asc(facts.createdAt)).limit(MAX_FACTS);
    return this.svc.factDTOs(rows);
  }

  @Get(':id/facts')
  async listFacts(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(ChronologyFactsQuerySchema) q: ChronologyFactsQuery): Promise<ChronologyFactDTO[]> {
    await this.svc.chronology(auth, id, 'view');
    return this.queryFacts(id, q);
  }

  @Post(':id/facts')
  async createFact(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateChronologyFactSchema) body: z.infer<typeof CreateChronologyFactSchema>): Promise<ChronologyFactDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const date = ai().normalizeChronologyDate(body.dateIso ?? null);
    let citations: Citation[] = [];
    if (body.sourceFileId) {
      const [src] = await getDb().select().from(chronologySources).where(and(eq(chronologySources.chronologyId, id), eq(chronologySources.fileId, body.sourceFileId)));
      if (!src) throw new BadRequestException('The source file must be one of this chronology\'s sources');
      if (body.quote?.trim()) {
        const c = await ai().chronologyCitationForQuote(body.sourceFileId, body.quote, body.description);
        if (!c) throw new BadRequestException('The quote was not found in the source file. Copy the passage exactly.');
        citations = [c];
      }
    } else if (body.quote?.trim()) {
      throw new BadRequestException('Pick the source file the quote comes from');
    }
    const entityIds = await this.svc.assertOwnIds('entities', id, body.entityIds ?? []);
    const issueIds = await this.svc.assertOwnIds('issues', id, body.issueIds ?? []);
    const [row] = await getDb().insert(facts).values({
      chronologyId: id, dateStart: date.dateStart, datePrecision: date.precision,
      dateText: body.dateText?.trim() || (date.iso ? formatChronologyDate(date.iso, date.precision) : ''),
      description: body.description, significance: body.significance, status: body.status, origin: 'manual',
      sourceFileId: body.sourceFileId ?? null, citations,
      metadata: { entitiesLinked: true, issuesLinked: true },
    }).returning();
    await this.svc.setLinks(row!.id, entityIds, issueIds);
    await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.fact_update', { type: DOC_CONTEXT, id }, { factId: row!.id, created: true });
    return (await this.svc.factDTOs([row!]))[0]!;
  }

  @Patch(':id/facts/:factId')
  async updateFact(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('factId') factId: string,
    @ZBody(UpdateChronologyFactSchema) body: z.infer<typeof UpdateChronologyFactSchema>,
  ): Promise<ChronologyFactDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const f = await this.svc.fact(id, factId);
    const patch: Partial<typeof facts.$inferInsert> = { editedBy: auth.user.id, updatedAt: new Date() };
    if (body.description !== undefined) patch.description = body.description;
    if (body.significance !== undefined) patch.significance = body.significance;
    if (body.status !== undefined) patch.status = body.status;
    if (body.dateIso !== undefined) {
      const d = ai().normalizeChronologyDate(body.dateIso);
      patch.dateStart = d.dateStart; patch.datePrecision = d.precision;
      if (body.dateText === undefined) patch.dateText = d.iso ? formatChronologyDate(d.iso, d.precision) : '';
    }
    if (body.dateText !== undefined) patch.dateText = body.dateText.trim();
    const entityIds = body.entityIds ? await this.svc.assertOwnIds('entities', id, body.entityIds) : undefined;
    const issueIds = body.issueIds ? await this.svc.assertOwnIds('issues', id, body.issueIds) : undefined;
    const [row] = await getDb().update(facts).set(patch).where(eq(facts.id, f.id)).returning();
    await this.svc.setLinks(f.id, entityIds, issueIds);
    await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.fact_update', { type: DOC_CONTEXT, id }, { factId, fields: Object.keys(body), status: body.status ?? null });
    return (await this.svc.factDTOs([row!]))[0]!;
  }

  @Delete(':id/facts/:factId')
  @HttpCode(204)
  async deleteFact(@Auth() auth: AuthContext, @Param('id') id: string, @Param('factId') factId: string): Promise<void> {
    await this.svc.chronology(auth, id, 'edit');
    const f = await this.svc.fact(id, factId);
    await getDb().delete(facts).where(eq(facts.id, f.id));
    const incs = await getDb().select().from(inconsistencies).where(and(eq(inconsistencies.chronologyId, id), sql`${inconsistencies.factIds} ? ${f.id}`));
    for (const inc of incs) {
      const left = (inc.factIds ?? []).filter((x) => x !== f.id);
      if (left.length < Math.min(2, (inc.factIds ?? []).length)) await getDb().delete(inconsistencies).where(eq(inconsistencies.id, inc.id));
      else await getDb().update(inconsistencies).set({ factIds: left, updatedAt: new Date() }).where(eq(inconsistencies.id, inc.id));
    }
    await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.fact_update', { type: DOC_CONTEXT, id }, { factId, deleted: true });
  }

  @Post(':id/facts/bulk')
  async bulkFacts(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(BulkChronologyFactsSchema) body: z.infer<typeof BulkChronologyFactsSchema>): Promise<{ updated: number }> {
    await this.svc.chronology(auth, id, 'edit');
    const rows = await getDb().update(facts).set({ status: body.status, editedBy: auth.user.id, updatedAt: new Date() })
      .where(and(eq(facts.chronologyId, id), inArray(facts.id, [...new Set(body.factIds)]))).returning({ id: facts.id });
    if (rows.length) await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.fact_update', { type: DOC_CONTEXT, id }, { bulk: true, status: body.status, count: rows.length });
    return { updated: rows.length };
  }

  // ───────────────────────── Entities ─────────────────────────

  @Get(':id/entities')
  async listEntities(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ChronologyEntityDTO[]> {
    await this.svc.chronology(auth, id, 'view');
    return this.svc.entityCounts(id);
  }

  @Post(':id/entities')
  async createEntity(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateChronologyEntitySchema) body: z.infer<typeof CreateChronologyEntitySchema>): Promise<ChronologyEntityDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const [e] = await getDb().insert(entities).values({ chronologyId: id, ...body, metadata: { origin: 'manual' } }).returning();
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { entityCreated: e!.id });
    return { id: e!.id, name: e!.name, kind: e!.kind, description: e!.description, aliases: e!.aliases ?? [], factCount: 0 };
  }

  private async entity(chronologyId: string, entityId: string) {
    assertUuid(entityId, 'Entity');
    const [e] = await getDb().select().from(entities).where(and(eq(entities.id, entityId), eq(entities.chronologyId, chronologyId)));
    if (!e) throw new NotFoundException('Entity not found');
    return e;
  }

  @Patch(':id/entities/:entityId')
  async updateEntity(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('entityId') entityId: string,
    @ZBody(UpdateChronologyEntitySchema) body: z.infer<typeof UpdateChronologyEntitySchema>,
  ): Promise<ChronologyEntityDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const e = await this.entity(id, entityId);
    const patch: Partial<typeof entities.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.kind !== undefined) patch.kind = body.kind;
    if (body.description !== undefined) patch.description = body.description;
    if (body.aliases !== undefined) patch.aliases = [...new Map(body.aliases.map((a) => [normalize(a), a])).values()];
    // A rename keeps the old name as an alias, so re-analysis still recognises it.
    if (body.name !== undefined && normalize(body.name) !== normalize(e.name) && body.aliases === undefined) {
      patch.aliases = [...new Map([...(e.aliases ?? []), e.name].map((a) => [normalize(a), a])).values()].filter((a) => normalize(a) !== normalize(body.name!));
    }
    if (Object.keys(patch).length) await getDb().update(entities).set(patch).where(eq(entities.id, e.id));
    if (body.name !== undefined) await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { entityId, fields: Object.keys(body) });
    return (await this.svc.entityCounts(id)).find((x) => x.id === e.id)!;
  }

  @Post(':id/entities/merge')
  async mergeEntities(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(MergeChronologyEntitiesSchema) body: z.infer<typeof MergeChronologyEntitiesSchema>): Promise<ChronologyEntityDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const from = await this.entity(id, body.fromId);
    const into = await this.entity(id, body.intoId);
    const db = getDb();
    const links = await db.select({ factId: factEntities.factId }).from(factEntities).where(eq(factEntities.entityId, from.id));
    if (links.length) await db.insert(factEntities).values(links.map((l) => ({ factId: l.factId, entityId: into.id }))).onConflictDoNothing();
    const aliases = [...new Map([...(into.aliases ?? []), from.name, ...(from.aliases ?? [])].map((a) => [normalize(a), a])).values()]
      .filter((a) => normalize(a) !== normalize(into.name));
    await db.update(entities).set({ aliases, description: into.description || from.description }).where(eq(entities.id, into.id));
    await db.delete(entities).where(eq(entities.id, from.id));
    await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { entityMerged: from.id, into: into.id, facts: links.length });
    return (await this.svc.entityCounts(id)).find((x) => x.id === into.id)!;
  }

  @Delete(':id/entities/:entityId')
  @HttpCode(204)
  async deleteEntity(@Auth() auth: AuthContext, @Param('id') id: string, @Param('entityId') entityId: string): Promise<void> {
    await this.svc.chronology(auth, id, 'edit');
    const e = await this.entity(id, entityId);
    await getDb().delete(entities).where(eq(entities.id, e.id));
    await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { entityDeleted: e.id });
  }

  // ───────────────────────── Issues ─────────────────────────

  @Get(':id/issues')
  async listIssues(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ChronologyIssueDTO[]> {
    await this.svc.chronology(auth, id, 'view');
    return this.svc.issueDTOs(id);
  }

  @Post(':id/issues')
  async createIssue(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateChronologyIssueSchema) body: z.infer<typeof CreateChronologyIssueSchema>): Promise<ChronologyIssueDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const [row] = await getDb().insert(chronologyIssues).values({ chronologyId: id, name: body.name, description: body.description, metadata: { origin: 'manual' } }).returning();
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { issueCreated: row!.id });
    return { id: row!.id, name: row!.name, description: row!.description, origin: 'manual', factCount: 0 };
  }

  private async issue(chronologyId: string, issueId: string) {
    assertUuid(issueId, 'Issue');
    const [i] = await getDb().select().from(chronologyIssues).where(and(eq(chronologyIssues.id, issueId), eq(chronologyIssues.chronologyId, chronologyId)));
    if (!i) throw new NotFoundException('Issue not found');
    return i;
  }

  @Patch(':id/issues/:issueId')
  async updateIssue(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('issueId') issueId: string,
    @ZBody(UpdateChronologyIssueSchema) body: z.infer<typeof UpdateChronologyIssueSchema>,
  ): Promise<ChronologyIssueDTO> {
    await this.svc.chronology(auth, id, 'edit');
    const i = await this.issue(id, issueId);
    const patch: Partial<typeof chronologyIssues.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (Object.keys(patch).length) await getDb().update(chronologyIssues).set(patch).where(eq(chronologyIssues.id, i.id));
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { issueId, fields: Object.keys(body) });
    return (await this.svc.issueDTOs(id)).find((x) => x.id === i.id)!;
  }

  @Delete(':id/issues/:issueId')
  @HttpCode(204)
  async deleteIssue(@Auth() auth: AuthContext, @Param('id') id: string, @Param('issueId') issueId: string): Promise<void> {
    await this.svc.chronology(auth, id, 'edit');
    const i = await this.issue(id, issueId);
    await getDb().delete(chronologyIssues).where(eq(chronologyIssues.id, i.id));
    await this.svc.bump(id);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { issueDeleted: i.id });
  }

  // ───────────────────────── Inconsistencies ─────────────────────────

  @Get(':id/inconsistencies')
  async listInconsistencies(@Auth() auth: AuthContext, @Param('id') id: string, @Query('status') status?: string): Promise<ChronologyInconsistencyDTO[]> {
    await this.svc.chronology(auth, id, 'view');
    if (status && !(CHRONOLOGY_INCONSISTENCY_STATUSES as readonly string[]).includes(status)) throw new BadRequestException('status must be open, resolved or dismissed');
    const rows = await getDb().select().from(inconsistencies).where(and(
      eq(inconsistencies.chronologyId, id), ...(status ? [eq(inconsistencies.status, status as 'open')] : []),
    )).orderBy(desc(inconsistencies.createdAt));
    return rows.map(toInconsistencyDTO);
  }

  @Patch(':id/inconsistencies/:incId')
  async updateInconsistency(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('incId') incId: string,
    @ZBody(UpdateChronologyInconsistencySchema) body: z.infer<typeof UpdateChronologyInconsistencySchema>,
  ): Promise<ChronologyInconsistencyDTO> {
    await this.svc.chronology(auth, id, 'edit');
    assertUuid(incId, 'Inconsistency');
    const [row] = await getDb().update(inconsistencies).set({
      status: body.status, resolvedBy: body.status === 'open' ? null : auth.user.id, updatedAt: new Date(),
    }).where(and(eq(inconsistencies.id, incId), eq(inconsistencies.chronologyId, id))).returning();
    if (!row) throw new NotFoundException('Inconsistency not found');
    await this.svc.touch(id);
    await this.audit.log(auth, 'chronology.update', { type: DOC_CONTEXT, id }, { inconsistencyId: incId, status: body.status });
    return toInconsistencyDTO(row);
  }

  // ───────────────────────── Export ─────────────────────────

  private assertDownloads(auth: AuthContext) {
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
  }

  /** Accepted and proposed facts, date-sorted, with sources and quotes (rejected facts excluded). CSV or a .docx table. */
  @Get(':id/export')
  async export(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response, @Query('format') format?: string): Promise<void> {
    const { chronology } = await this.svc.chronology(auth, id, 'view');
    const fmt = (format ?? 'csv').toLowerCase();
    if (fmt !== 'csv' && fmt !== 'docx') throw new BadRequestException("format must be 'csv' or 'docx'");
    this.assertDownloads(auth);
    const all = await this.queryFacts(id, {});
    const live = all.filter((f) => f.status !== 'rejected');
    const [ents, issues] = await Promise.all([this.svc.entityCounts(id), this.svc.issueDTOs(id)]);
    const entName = new Map(ents.map((e) => [e.id, e.name]));
    const issName = new Map(issues.map((i) => [i.id, i.name]));
    const rows = live.map((f) => ({
      date: formatChronologyDate(f.dateIso, f.datePrecision), dateIso: f.dateIso ?? '', dateText: f.dateText,
      description: f.description, significance: f.significance, status: f.status,
      entities: f.entityIds.map((x) => entName.get(x)).filter((x): x is string => !!x),
      issues: f.issueIds.map((x) => issName.get(x)).filter((x): x is string => !!x),
      sources: f.citations.map((c) => ({
        fileName: c.target.kind === 'file' ? c.target.fileName : c.target.title,
        page: c.target.kind === 'file' ? c.target.page ?? null : null, quote: c.quote,
      })),
    }));
    const base = slugify(chronology.name, 'chronology');
    await this.audit.log(auth, 'chronology.export', { type: DOC_CONTEXT, id }, { format: fmt, facts: rows.length });
    if (fmt === 'csv') {
      const csv = ai().buildChronologyCsv(rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', contentDisposition(`${base}-chronology.csv`));
      res.end(csv);
      return;
    }
    const buf = await ai().buildChronologyDocx({
      title: chronology.name,
      subtitle: `Chronology of facts: ${rows.length} fact${rows.length === 1 ? '' : 's'} (accepted and proposed), exported ${new Date().toISOString().slice(0, 10)}`,
      rows,
    });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${base}-chronology.docx`));
    res.setHeader('Content-Length', String(buf.length));
    res.end(buf);
  }

  // ───────────────────────── Drafts ─────────────────────────

  /** Phase 8 - H3: draft id -> the reason the matter fact record gave for it being outdated. */
  private async outdatedReasons(chronologyId: string): Promise<Map<string, string>> {
    const rows = await getDb().select({ subId: matterFactDependents.subId, reason: matterFactDependents.outdatedReason }).from(matterFactDependents)
      .where(and(eq(matterFactDependents.resourceId, chronologyId), eq(matterFactDependents.outdated, true)));
    return new Map(rows.filter((r) => r.reason).map((r) => [r.subId, r.reason!]));
  }

  @Get(':id/drafts')
  async listDrafts(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ChronologyDraftDTO[]> {
    const { chronology } = await this.svc.chronology(auth, id, 'view');
    const v = factsVersionOf(chronology);
    const reasons = await this.outdatedReasons(id); // Phase 8 - H
    return draftsOf(chronology).map((d) => ({ ...toDraftDTO(d, v), outdatedReason: reasons.get(d.id) ?? null })).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  @Post(':id/drafts')
  async createDraft(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateChronologyDraftSchema) body: z.infer<typeof CreateChronologyDraftSchema>): Promise<ChronologyDraftDTO> {
    await this.svc.chronology(auth, id, 'edit');
    if (body.entityId) await this.entity(id, body.entityId);
    if (body.issueId) await this.issue(id, body.issueId);
    let out: Awaited<ReturnType<ReturnType<typeof ai>['draftChronology']>>;
    try {
      out = await ai().draftChronology(id, { kind: body.kind, entityId: body.entityId, issueId: body.issueId, instructions: body.instructions, userId: auth.user.id });
    } catch (e) {
      this.logger.warn(`draft failed for chronology ${id}: ${(e as Error).message}`);
      throw new BadRequestException(`The draft could not be generated: ${(e as Error).message}`);
    }
    const draft: StoredDraft = {
      id: randomUUID(), kind: body.kind, title: out.title || CHRONOLOGY_DRAFT_LABELS[body.kind], markdown: out.markdown, citations: out.citations,
      createdAt: new Date().toISOString(), factsVersion: out.factsVersion, entityId: body.entityId ?? null, issueId: body.issueId ?? null,
      instructions: body.instructions ?? '', factCount: out.factCount, createdBy: auth.user.id,
    };
    // Re-read so a fact change during drafting is not lost; append the draft (newest kept).
    const [fresh] = await getDb().select().from(chronologies).where(eq(chronologies.id, id));
    const drafts = [...draftsOf(fresh!), draft].slice(-MAX_DRAFTS);
    await getDb().update(chronologies).set({
      metadata: sql`jsonb_set(${chronologies.metadata}, '{drafts}', ${JSON.stringify(drafts)}::jsonb)`, updatedAt: new Date(),
    }).where(eq(chronologies.id, id));
    // Phase 8 - H3: remember which matter facts this draft was built on, so a later change marks it outdated.
    if (fresh!.matterId) {
      await this.svc.syncMatter(null, fresh!.matterId);
      await ai().registerFactDependent({
        matterId: fresh!.matterId, kind: 'chronology_draft', resourceType: 'chronology', resourceId: id, subId: draft.id, title: draft.title, factIds: out.factIds,
      }).catch((e: Error) => this.logger.warn(`could not register draft dependency: ${e.message}`));
    }
    await this.audit.log(auth, 'chronology.draft', { type: DOC_CONTEXT, id }, { draftId: draft.id, kind: body.kind, facts: out.factCount, citations: out.citations.length });
    return toDraftDTO(draft, factsVersionOf(fresh!));
  }

  private async draft(id: string, draftId: string, c: ChronologyRow): Promise<StoredDraft> {
    const d = draftsOf(c).find((x) => x.id === draftId);
    if (!d) throw new NotFoundException('Draft not found');
    return d;
  }

  @Delete(':id/drafts/:draftId')
  @HttpCode(204)
  async deleteDraft(@Auth() auth: AuthContext, @Param('id') id: string, @Param('draftId') draftId: string): Promise<void> {
    const { chronology } = await this.svc.chronology(auth, id, 'edit');
    await this.draft(id, draftId, chronology);
    const drafts = draftsOf(chronology).filter((d) => d.id !== draftId);
    await getDb().update(chronologies).set({
      metadata: sql`jsonb_set(${chronologies.metadata}, '{drafts}', ${JSON.stringify(drafts)}::jsonb)`, updatedAt: new Date(),
    }).where(eq(chronologies.id, id));
    await ai().removeFactDependent(id, draftId).catch(() => undefined); // Phase 8 - H
    await this.audit.log(auth, 'chronology.draft', { type: DOC_CONTEXT, id }, { draftId, deleted: true });
  }

  /** The draft as .docx (Phase 1 markdownToDocx, citations as footnotes). */
  @Get(':id/drafts/:draftId/export')
  async exportDraft(@Auth() auth: AuthContext, @Param('id') id: string, @Param('draftId') draftId: string, @Res() res: Response): Promise<void> {
    const { chronology } = await this.svc.chronology(auth, id, 'view');
    this.assertDownloads(auth);
    const d = await this.draft(id, draftId, chronology);
    const buf = await ai().markdownToDocx({ title: d.title, markdown: await ai().dlpFilterExport(auth.workspace.id, auth.user.id, d.markdown, 'chronology'), citations: d.citations ?? [], includeCitations: true });
    await this.audit.log(auth, 'chronology.export', { type: DOC_CONTEXT, id }, { format: 'docx', draftId });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(d.title, 'draft')}.docx`));
    res.setHeader('Content-Length', String(buf.length));
    res.end(buf);
  }
}

