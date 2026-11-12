// Phase 8 — G (G6): agentic DMS search — the review side. The Assist tool `search_dms` (packages/ai) plans and runs
// the search; when many files match it pauses, and the thread shows the list from GET /assist/dms-searches. The user
// imports the files they choose (their own connection only) or dismisses the list.
import { BadRequestException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { and, desc, dmsAgentSearches, dmsConnections, eq, getDb } from '@edura/db';
import {
  DmsAgentFiltersSchema, DmsAgentImportSchema, DMS_AGENT_MAX_QUERIES,
  type DmsAgentSearchDTO, type DmsImportResultDTO, type DmsSearchResultDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { Feature } from '../common/features.js';
import { ai } from '../common/lazy.js';
import { toFileDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const RunSchema = z.object({
  threadId: z.string().uuid(),
  queries: z.array(z.string().trim().min(1).max(200)).min(1).max(DMS_AGENT_MAX_QUERIES),
  filters: DmsAgentFiltersSchema.default({}),
  /** false = always stop for review. */
  autoImport: z.boolean().default(true),
});

function providerError(e: unknown): never {
  const err = e as Error & { reconnect?: boolean };
  if (err.name === 'DmsAuthError') throw new BadRequestException(err.message);
  if (err.name === 'DmsProviderError') throw new BadRequestException(`The document system returned an error: ${err.message.slice(0, 200)}`);
  if (/No connected document system/.test(err.message)) throw new BadRequestException(err.message);
  throw e;
}

@Controller('assist/dms-searches')
@Feature('dms_agent')
export class DmsAgentController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  /** The caller's own search runs and their connection (another user's runs are never visible). */
  private async own(auth: AuthContext, id: string) {
    assertUuid(id, 'Search');
    const [row] = await getDb().select({ s: dmsAgentSearches, c: dmsConnections }).from(dmsAgentSearches)
      .innerJoin(dmsConnections, eq(dmsConnections.id, dmsAgentSearches.connectionId))
      .where(and(eq(dmsAgentSearches.id, id), eq(dmsAgentSearches.workspaceId, auth.workspace.id), eq(dmsAgentSearches.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Search not found');
    return row;
  }

  @Get()
  async list(@Auth() auth: AuthContext, @Query('threadId') threadId?: string, @Query('status') status?: string): Promise<DmsAgentSearchDTO[]> {
    if (threadId) await this.access.thread(auth, assertUuid(threadId, 'Thread'), 'view');
    const rows = await getDb().select({ s: dmsAgentSearches, c: dmsConnections }).from(dmsAgentSearches)
      .innerJoin(dmsConnections, eq(dmsConnections.id, dmsAgentSearches.connectionId))
      .where(and(
        eq(dmsAgentSearches.workspaceId, auth.workspace.id), eq(dmsAgentSearches.userId, auth.user.id),
        threadId ? eq(dmsAgentSearches.threadId, threadId) : undefined,
        status === 'review' || status === 'imported' || status === 'dismissed' || status === 'empty' ? eq(dmsAgentSearches.status, status) : undefined,
      ))
      .orderBy(desc(dmsAgentSearches.createdAt)).limit(50);
    return rows.map((r) => ai().toDmsAgentSearchDTO(r.s, r.c));
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<DmsAgentSearchDTO> {
    const r = await this.own(auth, id);
    return ai().toDmsAgentSearchDTO(r.s, r.c);
  }

  /** Runs the agentic search directly (the same as the Assist tool), e.g. from the thread's DMS panel. */
  @Post()
  async run(@Auth() auth: AuthContext, @ZBody(RunSchema) body: z.infer<typeof RunSchema>): Promise<DmsAgentSearchDTO & { imported: DmsImportResultDTO | null }> {
    if (auth.role === 'guest') throw new ForbiddenException('Your role cannot import from document systems');
    await this.access.thread(auth, body.threadId, 'edit');
    const r = await ai().runDmsAgentSearch({
      workspaceId: auth.workspace.id, userId: auth.user.id, threadId: body.threadId, queries: body.queries, filters: body.filters, autoImport: body.autoImport,
    }).catch(providerError);
    return { ...r.search, imported: r.imported ? { files: r.imported.files.map(toFileDTO), skipped: r.imported.skipped } : null };
  }

  /** Imports the chosen results into the search's thread (confirmation of a paused search). */
  @Post(':id/import')
  @HttpCode(201)
  async import(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(DmsAgentImportSchema) body: z.infer<typeof DmsAgentImportSchema>): Promise<DmsImportResultDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Your role cannot import from document systems');
    const { s, c } = await this.own(auth, id);
    if (!s.threadId) throw new BadRequestException('This search has no thread to import into');
    if (c.status !== 'active') throw new BadRequestException('Reconnect this account first');
    await this.access.thread(auth, s.threadId, 'edit');
    const offered = new Set((s.results as DmsSearchResultDTO[]).map((r) => r.id));
    const ids = [...new Set(body.ids)];
    if (ids.some((i) => !offered.has(i))) throw new BadRequestException('Only files from this search can be imported');
    const out = await ai().importDmsRefs({ workspaceId: auth.workspace.id, userId: auth.user.id, threadId: s.threadId, connection: c, ids, via: 'review' }).catch(providerError);
    const importedFileIds = [...new Set([...s.importedFileIds, ...out.files.map((f) => f.id)])];
    await getDb().update(dmsAgentSearches).set({ status: 'imported', importedFileIds, updatedAt: new Date() }).where(eq(dmsAgentSearches.id, s.id));
    await this.audit.log(auth, 'dms.agent_import', { type: 'dms_agent_search', id: s.id }, { imported: out.files.length, skipped: out.skipped.length, auto: false });
    return { files: out.files.map(toFileDTO), skipped: out.skipped };
  }

  @Post(':id/dismiss')
  @HttpCode(204)
  async dismiss(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { s } = await this.own(auth, id);
    if (s.status === 'review') await getDb().update(dmsAgentSearches).set({ status: 'dismissed', updatedAt: new Date() }).where(eq(dmsAgentSearches.id, s.id));
  }
}
