import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post,
} from '@nestjs/common';
import type { z } from 'zod';
import { and, chronologies, citeChecks, contracts, eq, getDb, kgEdges, matters, researchRuns } from '@edura/db';
import {
  CreateGraphEdgeSchema, GraphFlagsRequestSchema, GraphIngestRequestSchema, GraphSearchQuerySchema, normalizeCelex, UpdateGraphEdgeSchema,
  type GraphEdgeDTO, type GraphFlagsDTO, type GraphNodeDetailDTO, type GraphNodeDTO, type GraphStatsDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { GraphService } from './graph.service.js';

const EDGE = (id: string) => ({ type: 'kg_edge', id });

@Controller('graph')
export class GraphController {
  constructor(
    private readonly svc: GraphService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  @Get('stats')
  stats(@Auth() auth: AuthContext): Promise<GraphStatsDTO> {
    return ai().graphStats(auth.workspace.id);
  }

  @Get('search')
  search(@Auth() auth: AuthContext, @ZQuery(GraphSearchQuerySchema) q: z.infer<typeof GraphSearchQuerySchema>): Promise<GraphNodeDTO[]> {
    return ai().searchGraphNodes({ workspaceId: auth.workspace.id, q: q.q, kind: q.kind, scope: q.scope, limit: q.limit, isVisible: this.svc.visibility(auth) });
  }

  /** Look a public authority up by its key (e.g. `celex:32016R0679`, `cl:cluster:123`). */
  @Get('lookup/:key')
  async lookup(@Param('key') key: string): Promise<GraphNodeDTO> {
    const [row] = await ai().findPublicGraphNodes([decodeURIComponent(key).slice(0, 200)]);
    if (!row) throw new NotFoundException('Not in the knowledge graph yet');
    return ai().toGraphNodeDTO(row);
  }

  @Get('nodes/:id')
  async node(@Auth() auth: AuthContext, @Param('id') id: string): Promise<GraphNodeDetailDTO> {
    assertUuid(id, 'Node');
    const detail = await ai().graphNodeDetail(id, auth.workspace.id, this.svc.visibility(auth));
    if (!detail) throw new NotFoundException('Node not found');
    return detail;
  }

  /** Precedent flags for cited authorities (read-only; viewers may call it). Unknown EU acts are queued for a refresh. */
  @Post('flags')
  @HttpCode(200)
  @AllowViewer()
  async flags(@ZBody(GraphFlagsRequestSchema) body: z.infer<typeof GraphFlagsRequestSchema>): Promise<GraphFlagsDTO> {
    const a = ai();
    return { flags: await a.precedentFlags(body.authorities, { onMissingAct: (celex) => a.queueActRefresh(celex) }) };
  }

  /** Index one object into the graph (queued). The caller must be able to see the object. */
  @Post('ingest')
  @HttpCode(202)
  async ingest(@Auth() auth: AuthContext, @ZBody(GraphIngestRequestSchema) body: z.infer<typeof GraphIngestRequestSchema>): Promise<{ queued: true; source: string; id: string }> {
    const db = getDb();
    const ws = auth.workspace.id;
    let id = body.id;
    switch (body.source) {
      case 'contract': {
        assertUuid(id, 'Contract');
        const [c] = await db.select({ ownerId: contracts.ownerId }).from(contracts).where(and(eq(contracts.id, id), eq(contracts.workspaceId, ws)));
        if (!c) throw new NotFoundException('Contract not found');
        await this.access.resource(auth, 'contract', id, c.ownerId, 'view', 'Contract');
        break;
      }
      case 'matter': {
        assertUuid(id, 'Matter');
        const [m] = await db.select({ ownerId: matters.ownerId }).from(matters).where(and(eq(matters.id, id), eq(matters.workspaceId, ws)));
        if (!m) throw new NotFoundException('Matter not found');
        await this.access.resource(auth, 'matter', id, m.ownerId, 'view', 'Matter');
        break;
      }
      case 'chronology': {
        assertUuid(id, 'Chronology');
        const [ch] = await db.select({ ownerId: chronologies.ownerId }).from(chronologies).where(and(eq(chronologies.id, id), eq(chronologies.workspaceId, ws)));
        if (!ch) throw new NotFoundException('Chronology not found');
        await this.access.resource(auth, 'chronology', id, ch.ownerId, 'view', 'Chronology');
        break;
      }
      case 'research': {
        assertUuid(id, 'Research run');
        const [r] = await db.select({ id: researchRuns.id }).from(researchRuns)
          .where(and(eq(researchRuns.id, id), eq(researchRuns.workspaceId, ws), eq(researchRuns.userId, auth.user.id)));
        if (!r) throw new NotFoundException('Research run not found');
        break;
      }
      case 'citecheck': {
        assertUuid(id, 'Cite check');
        const [c] = await db.select({ userId: citeChecks.userId }).from(citeChecks).where(and(eq(citeChecks.id, id), eq(citeChecks.workspaceId, ws)));
        if (!c || (c.userId !== auth.user.id && !isAdminRole(auth.role))) throw new NotFoundException('Cite check not found');
        break;
      }
      case 'celex': {
        const celex = normalizeCelex(id);
        if (!celex) throw new BadRequestException('Not a CELEX number (e.g. 32016R0679)');
        id = celex;
        break;
      }
      case 'workspace':
        if (!isAdminRole(auth.role)) throw new ForbiddenException('Only workspace admins can index the whole workspace');
        id = ws;
        break;
    }
    await this.svc.dispatch(body.source === 'celex'
      ? { action: 'refresh', source: 'celex', sourceId: id }
      : { action: 'ingest', workspaceId: ws, source: body.source, sourceId: id });
    await this.audit.log(auth, 'graph.ingest', { type: body.source, id }, { source: body.source });
    return { queued: true, source: body.source, id };
  }

  /** Two nodes the caller can see (404 otherwise). */
  private async visiblePair(auth: AuthContext, fromId: string, toId: string) {
    const rows = await ai().graphNodesByIds([fromId, toId]);
    const visible = await this.svc.visibility(auth)(rows.filter((r) => r.workspaceId === null || r.workspaceId === auth.workspace.id));
    const from = rows.find((r) => r.id === fromId && visible.has(r.id));
    const to = rows.find((r) => r.id === toId && visible.has(r.id));
    if (!from || !to) throw new NotFoundException('Node not found');
    return { from, to };
  }

  /** A manual link between two visible nodes, kept in this workspace only. */
  @Post('edges')
  async createEdge(@Auth() auth: AuthContext, @ZBody(CreateGraphEdgeSchema) body: z.infer<typeof CreateGraphEdgeSchema>): Promise<GraphEdgeDTO> {
    if (body.fromId === body.toId) throw new BadRequestException('A node cannot link to itself');
    await this.visiblePair(auth, body.fromId, body.toId);
    const [existing] = await getDb().select({ id: kgEdges.id }).from(kgEdges)
      .where(and(eq(kgEdges.fromId, body.fromId), eq(kgEdges.toId, body.toId), eq(kgEdges.kind, body.kind)));
    if (existing) throw new ConflictException('These nodes are already linked this way');
    const [row] = await getDb().insert(kgEdges).values({
      workspaceId: auth.workspace.id, fromId: body.fromId, toId: body.toId, kind: body.kind, source: 'manual',
      evidence: { source: 'Manual link', note: body.note || null, date: new Date().toISOString().slice(0, 10) },
      metadata: { manual: true, createdBy: auth.user.id, createdByName: auth.user.name },
    }).returning();
    await this.audit.log(auth, 'graph.edge_update', EDGE(row!.id), { op: 'create', kind: body.kind, fromId: body.fromId, toId: body.toId });
    return ai().toGraphEdgeDTO(row!);
  }

  /** The workspace's own edge (both ends visible). */
  private async ownEdge(auth: AuthContext, id: string) {
    assertUuid(id, 'Edge');
    const [edge] = await getDb().select().from(kgEdges).where(eq(kgEdges.id, id));
    if (!edge || (edge.workspaceId !== null && edge.workspaceId !== auth.workspace.id)) throw new NotFoundException('Edge not found');
    await this.visiblePair(auth, edge.fromId, edge.toId);
    if (edge.workspaceId === null) throw new ForbiddenException('Public-law links are shared by every workspace and cannot be edited here');
    return edge;
  }

  /** Correct a workspace edge (treatment or note). The correction survives re-ingestion. */
  @Patch('edges/:id')
  async updateEdge(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateGraphEdgeSchema) body: z.infer<typeof UpdateGraphEdgeSchema>): Promise<GraphEdgeDTO> {
    const edge = await this.ownEdge(auth, id);
    const evidence = { ...(edge.evidence as Record<string, unknown>), ...(body.note !== undefined ? { note: body.note || null } : {}) };
    const override = { by: auth.user.id, byName: auth.user.name, at: new Date().toISOString(), previousTreatment: edge.treatment };
    const [row] = await getDb().update(kgEdges).set({
      treatment: body.treatment ?? edge.treatment, evidence, metadata: { ...(edge.metadata as Record<string, unknown>), override },
    }).where(eq(kgEdges.id, id)).returning();
    await this.audit.log(auth, 'graph.edge_update', EDGE(id), { op: 'update', treatment: body.treatment ?? null, previous: edge.treatment, note: body.note !== undefined });
    return ai().toGraphEdgeDTO(row!);
  }

  /** Remove a manual link (ingested links are rebuilt from their sources, so only manual ones can be removed). */
  @Delete('edges/:id')
  @HttpCode(204)
  async deleteEdge(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const edge = await this.ownEdge(auth, id);
    if (edge.source !== 'manual' || !(edge.metadata as Record<string, unknown>)?.manual) throw new ForbiddenException('Only manual links can be removed');
    await getDb().delete(kgEdges).where(eq(kgEdges.id, id));
    await this.audit.log(auth, 'graph.edge_update', EDGE(id), { op: 'delete', kind: edge.kind });
  }
}
