import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Post } from '@nestjs/common';
import { and, eq, getDb, inArray, projects, watchFeeds, watchGapFindings, watchMatches, watchProfiles } from '@edura/db';
import { enqueueWatch } from '@edura/queue';
import type { WatchCatalogueEntryDTO, WatchGapAnalysisDTO } from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { catalogueEntry, WATCH_CATALOGUE } from './catalogue.js';
import { feedVisibility } from './watch.service.js';
import { Feature } from '../common/features.js'; // Phase 11 — B3 (preview feature)

const logger = new Logger('WatchP8');

/** Phase 8 - H2: gap analysis on relevant items and the one-click catalogue of public feeds. */
@Controller('watch')
export class WatchP8Controller {
  constructor(private readonly audit: AuditService, private readonly access: AccessService) {}

  // ───────────── feed catalogue ─────────────

  private async catalogueState(auth: AuthContext): Promise<WatchCatalogueEntryDTO[]> {
    const feeds = await getDb().select().from(watchFeeds).where(feedVisibility(auth.workspace.id));
    return WATCH_CATALOGUE.map((e) => {
      // A workspace feed wins over a built-in one with the same URL.
      const mine = feeds.find((f) => f.url === e.url && f.workspaceId === auth.workspace.id);
      const builtIn = feeds.find((f) => f.url === e.url && f.workspaceId === null);
      const feed = mine ?? builtIn ?? null;
      return { ...e, feedId: feed?.id ?? null, enabled: !!feed && feed.enabled };
    });
  }

  @Get('catalogue')
  async catalogue(@Auth() auth: AuthContext): Promise<WatchCatalogueEntryDTO[]> {
    if (auth.role === 'guest') throw new ForbiddenException('Watch is not available to guests');
    return this.catalogueState(auth);
  }

  /** Switches catalogue feeds on (creating the workspace feed when needed). */
  @Post('catalogue/enable')
  @HttpCode(200)
  @Roles('owner', 'admin')
  async enable(@Auth() auth: AuthContext, @Body() body: { keys?: unknown }): Promise<WatchCatalogueEntryDTO[]> {
    const keys = Array.isArray(body?.keys) ? [...new Set(body.keys.map(String))].slice(0, 60) : [];
    if (!keys.length) throw new BadRequestException('Pass the catalogue keys to enable');
    const entries = keys.map((k) => catalogueEntry(k));
    if (entries.some((e) => !e)) throw new NotFoundException('Unknown catalogue entry');
    const db = getDb();
    for (const e of entries as NonNullable<(typeof entries)[number]>[]) {
      const feeds = await db.select().from(watchFeeds).where(and(eq(watchFeeds.url, e.url), feedVisibility(auth.workspace.id)));
      const existing = feeds.find((f) => f.workspaceId === auth.workspace.id) ?? feeds.find((f) => f.workspaceId === null);
      let feedId: string;
      if (existing) {
        feedId = existing.id;
        if (existing.workspaceId !== null && !existing.enabled) await db.update(watchFeeds).set({ enabled: true, lastError: null }).where(eq(watchFeeds.id, existing.id));
        else if (existing.workspaceId === null) continue; // built-in and already on for everyone
        else continue;
      } else {
        const [row] = await db.insert(watchFeeds).values({
          workspaceId: auth.workspace.id, name: e.name, url: e.url, kind: e.kind, jurisdiction: e.jurisdiction, metadata: { catalogueKey: e.key },
        }).returning({ id: watchFeeds.id });
        feedId = row!.id;
      }
      await enqueueWatch({ action: 'fetch', feedId }).catch((err) => logger.warn(`could not enqueue fetch for ${e.key}: ${(err as Error).message}`));
      await this.audit.log(auth, 'watch.catalogue_enable', { type: 'watch_feed', id: feedId }, { key: e.key, enabled: true });
    }
    return this.catalogueState(auth);
  }

  @Post('catalogue/:key/disable')
  @HttpCode(200)
  @Roles('owner', 'admin')
  async disable(@Auth() auth: AuthContext, @Param('key') key: string): Promise<WatchCatalogueEntryDTO[]> {
    const e = catalogueEntry(key);
    if (!e) throw new NotFoundException('Unknown catalogue entry');
    const [feed] = await getDb().select().from(watchFeeds).where(and(eq(watchFeeds.url, e.url), eq(watchFeeds.workspaceId, auth.workspace.id))).limit(1);
    if (!feed) throw new BadRequestException('This feed is not enabled for the workspace (built-in feeds cannot be switched off)');
    await getDb().update(watchFeeds).set({ enabled: false }).where(eq(watchFeeds.id, feed.id));
    await this.audit.log(auth, 'watch.catalogue_enable', { type: 'watch_feed', id: feed.id }, { key, enabled: false });
    return this.catalogueState(auth);
  }

  // ───────────── gap analysis ─────────────

  private async ownMatch(auth: AuthContext, matchId: string) {
    if (auth.role === 'guest') throw new ForbiddenException('Watch is not available to guests');
    assertUuid(matchId, 'Match');
    const [found] = await getDb().select({ match: watchMatches, profile: watchProfiles }).from(watchMatches)
      .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId))
      .where(and(eq(watchMatches.id, matchId), eq(watchProfiles.ownerId, auth.user.id), eq(watchProfiles.workspaceId, auth.workspace.id))).limit(1);
    if (!found) throw new NotFoundException('Match not found');
    return found;
  }

  private async toDto(matchId: string, profileProjectIds: string[]): Promise<WatchGapAnalysisDTO> {
    const [row] = await getDb().select().from(watchGapFindings).where(eq(watchGapFindings.matchId, matchId)).limit(1);
    const ids = row?.projectIds?.length ? row.projectIds : profileProjectIds;
    const names = ids.length ? await getDb().select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids)) : [];
    if (!row) {
      return { matchId, status: 'none', summary: '', findings: [], projects: names, ranAt: null, error: null };
    }
    return {
      matchId, status: row.status, summary: row.summary, findings: row.findings ?? [], projects: names,
      ranAt: row.ranAt ? iso(row.ranAt) : null, error: row.error,
    };
  }

  @Get('matches/:id/gap')
  async getGap(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WatchGapAnalysisDTO> {
    const { profile } = await this.ownMatch(auth, id);
    return this.toDto(id, (profile.metadata as { gapProjectIds?: string[] } | null)?.gapProjectIds ?? []);
  }

  /** Runs (or re-runs) the gap analysis now. The caller must be able to read every configured project. */
  @Post('matches/:id/gap')
  @HttpCode(200)
  @Feature('watch_gap_analysis') // Phase 11 — B3: preview feature
  async runGap(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WatchGapAnalysisDTO> {
    if (auth.role === 'viewer') throw new ForbiddenException('Your role cannot run gap analysis');
    const { profile } = await this.ownMatch(auth, id);
    const configured = (profile.metadata as { gapProjectIds?: string[] } | null)?.gapProjectIds ?? [];
    if (!configured.length) throw new BadRequestException('Choose the policy or contract projects to compare against in the profile first');
    for (const pid of configured) await this.access.project(auth, pid, 'view');
    await ai().runWatchGapForMatch(id);
    await this.audit.log(auth, 'watch.gap_analysis', { type: 'watch_match', id }, { projects: configured.length });
    return this.toDto(id, configured);
  }
}
