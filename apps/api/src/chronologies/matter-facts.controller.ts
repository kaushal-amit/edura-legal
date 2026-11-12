import { Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { and, asc, chronologies, eq, facts, getDb, inArray, matterFactDependents, matterFacts, matters, sql } from '@edura/db';
import type { MatterFactDependentDTO, MatterFactDTO, MatterFactsDTO } from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ChronologiesService } from './chronologies.service.js';

/** Phase 8 - H3: the matter-level fact record, built from the facts of every chronology attached to the matter. */
@Controller('matters/:id/facts')
export class MatterFactsController {
  constructor(
    private readonly access: AccessService,
    private readonly svc: ChronologiesService,
    private readonly audit: AuditService,
  ) {}

  private async matter(auth: AuthContext, id: string, need: 'view' | 'edit') {
    if (auth.role === 'guest') throw new ForbiddenException('Not available to guests');
    assertUuid(id, 'Matter');
    const [m] = await getDb().select().from(matters).where(and(eq(matters.id, id), eq(matters.workspaceId, auth.workspace.id))).limit(1);
    if (!m) throw new NotFoundException('Matter not found');
    await this.access.resource(auth, 'matter', m.id, m.ownerId, need, 'Matter');
    return m;
  }

  private async build(auth: AuthContext, matterId: string): Promise<MatterFactsDTO> {
    const db = getDb();
    const chronRows = await db.select().from(chronologies).where(and(eq(chronologies.matterId, matterId), eq(chronologies.workspaceId, auth.workspace.id)));
    const visible = await this.svc.visible(auth, chronRows);
    const visibleIds = new Set(visible.map((v) => v.chronology.id));
    const names = new Map(visible.map((v) => [v.chronology.id, v.chronology.name]));
    const rows = await db.select().from(matterFacts).where(eq(matterFacts.matterId, matterId))
      .orderBy(sql`${matterFacts.dateStart} asc nulls last`, asc(matterFacts.createdAt));
    const mine = rows.filter((r) => (r.chronologyIds ?? []).some((c) => visibleIds.has(c)));
    // A merged record can combine facts from chronologies this user cannot open (another owner, a wall). Rebuild its
    // wording and citations from the visible source facts only, so nothing from a hidden chronology is shown.
    const sourceIds = [...new Set(mine.flatMap((r) => r.factIds ?? []))];
    const sources = sourceIds.length
      ? await db.select({ id: facts.id, chronologyId: facts.chronologyId, description: facts.description, citations: facts.citations })
        .from(facts).where(inArray(facts.id, sourceIds))
      : [];
    const visibleSource = new Map(sources.filter((f) => visibleIds.has(f.chronologyId)).map((f) => [f.id, f]));
    const factDtos: MatterFactDTO[] = mine.flatMap((r) => {
      const own = (r.factIds ?? []).map((id) => visibleSource.get(id)).filter((f): f is NonNullable<typeof f> => !!f);
      if (!own.length) return [];
      const ids = (r.chronologyIds ?? []).filter((c) => visibleIds.has(c));
      const seen = new Set<string>();
      const citations = own.flatMap((f) => f.citations ?? []).filter((c) => {
        const key = JSON.stringify([c.target, c.quote]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const description = own.some((f) => f.description === r.description) ? r.description : own[0]!.description;
      return [{
        id: r.id, dateIso: r.dateStart ? r.dateStart.toISOString().slice(0, 10) : null, dateText: r.dateText, description,
        significance: r.significance, status: r.status as MatterFactDTO['status'], chronologyIds: ids, chronologyNames: ids.map((c) => names.get(c) ?? ''),
        factCount: own.length, citations, changeVersion: r.changeVersion,
      }];
    });
    const factCounts = visible.length
      ? await db.select({ id: facts.chronologyId, n: sql<number>`count(*)::int` }).from(facts).where(inArray(facts.chronologyId, [...visibleIds])).groupBy(facts.chronologyId)
      : [];
    const deps = await db.select().from(matterFactDependents).where(eq(matterFactDependents.matterId, matterId));
    const dependents: MatterFactDependentDTO[] = deps.filter((d) => d.resourceType !== 'chronology' || visibleIds.has(d.resourceId)).map((d) => ({
      id: d.id, kind: d.kind, title: d.title, resourceType: d.resourceType, resourceId: d.resourceId, subId: d.subId, outdated: d.outdated,
      outdatedReason: d.outdatedReason, outdatedAt: d.outdatedAt ? iso(d.outdatedAt) : null,
      link: d.resourceType === 'chronology' ? `/chronologies/${d.resourceId}?tab=drafts` : '',
    })).sort((a, b) => Number(b.outdated) - Number(a.outdated) || a.title.localeCompare(b.title));
    return {
      matterId,
      facts: factDtos,
      counts: {
        accepted: factDtos.filter((f) => f.status === 'accepted').length,
        proposed: factDtos.filter((f) => f.status === 'proposed').length,
        rejected: factDtos.filter((f) => f.status === 'rejected').length,
      },
      chronologies: visible.map((v) => ({
        id: v.chronology.id, name: v.chronology.name, status: v.chronology.status, factCount: factCounts.find((f) => f.id === v.chronology.id)?.n ?? 0,
      })),
      dependents,
      outdatedCount: dependents.filter((d) => d.outdated).length,
    };
  }

  @Get()
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterFactsDTO> {
    const m = await this.matter(auth, id, 'view');
    const [{ n } = { n: 0 }] = await getDb().select({ n: sql<number>`count(*)::int` }).from(matterFacts).where(eq(matterFacts.matterId, m.id));
    // First view of a matter whose chronologies pre-date the fact record: build it now.
    if (Number(n) === 0) await ai().syncMatterFacts(m.id, { userId: auth.user.id }).catch(() => undefined);
    return this.build(auth, m.id);
  }

  @Post('sync')
  @HttpCode(200)
  async sync(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterFactsDTO> {
    const m = await this.matter(auth, id, 'edit');
    const out = await ai().syncMatterFacts(m.id, { userId: auth.user.id });
    await this.audit.log(auth, 'matter.facts_sync', { type: 'matter', id: m.id }, out as unknown as Record<string, unknown>);
    return this.build(auth, m.id);
  }
}
