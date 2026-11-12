import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger,
  NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, desc, eq, getDb, ilike, inArray, ne, or, sql, watchFeeds, watchItems, watchMatches, watchProfiles,
} from '@edura/db';
import { enqueueIngest, enqueueWatch, tryLock } from '@edura/queue';
import {
  CreateWatchFeedSchema, CreateWatchProfileSchema, DraftWatchEmailSchema, SaveWatchToVaultSchema,
  UpdateWatchFeedSchema, UpdateWatchMatchSchema, UpdateWatchProfileSchema, WatchItemsQuerySchema,
  type WatchEmailDraftDTO, type WatchFeedDTO, type WatchItemDTO, type WatchItemDetailDTO, type WatchProfileDTO,
  type Paginated, type FileDTO,
} from '@edura/shared';
import { ai, retrieval } from '../common/lazy.js';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { toFileDTO } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  feedDto, feedVisibility, itemDetailDto, itemListDto, likePattern, loadOwnedItem, profileDto, WatchService,
  type WatchProfileRow,
} from './watch.service.js';

const logger = new Logger('WatchController');
const WATCH_PAGE = 50;

/** Enqueue without failing the request (Redis may be down; the tick picks due work up later). */
async function safeEnqueue(job: Parameters<typeof enqueueWatch>[0]): Promise<void> {
  try {
    await enqueueWatch(job);
  } catch (err) {
    logger.warn(`could not enqueue watch job ${job.action}: ${(err as Error).message}`);
  }
}

/** Guests are external collaborators: they have no watch access. */
function notGuest(auth: AuthContext): void {
  if (auth.role === 'guest') throw new ForbiddenException('Watch is not available to guests');
}

@Controller('watch')
export class WatchController {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly watch: WatchService,
  ) {}

  // ───────────── feeds ─────────────

  @Get('feeds')
  async listFeeds(@Auth() auth: AuthContext): Promise<WatchFeedDTO[]> {
    notGuest(auth);
    const rows = await getDb().select({ feed: watchFeeds, itemCount: this.watch.itemCountSql() })
      .from(watchFeeds)
      .where(feedVisibility(auth.workspace.id))
      .orderBy(asc(watchFeeds.workspaceId), asc(watchFeeds.name));
    return rows.map((r) => feedDto(r.feed, r.itemCount));
  }

  @Post('feeds')
  @Roles('owner', 'admin')
  async createFeed(@Auth() auth: AuthContext, @ZBody(CreateWatchFeedSchema) body: z.infer<typeof CreateWatchFeedSchema>): Promise<WatchFeedDTO> {
    await assertFeedUrlOrThrow(body.url);
    const [row] = await getDb().insert(watchFeeds).values({
      workspaceId: auth.workspace.id, name: body.name, url: body.url, kind: body.kind, jurisdiction: body.jurisdiction,
    }).returning();
    await this.audit.log(auth, 'watch.feed_update', { type: 'watch_feed', id: row!.id }, { op: 'create', url: body.url });
    return feedDto(row!, 0);
  }

  @Patch('feeds/:id')
  @Roles('owner', 'admin')
  async updateFeed(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateWatchFeedSchema) body: z.infer<typeof UpdateWatchFeedSchema>): Promise<WatchFeedDTO> {
    const feed = await this.ownFeed(auth, id);
    if (body.url) await assertFeedUrlOrThrow(body.url);
    const patch: Partial<typeof watchFeeds.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.url !== undefined) { patch.url = body.url; patch.lastError = null; }
    if (body.kind !== undefined) patch.kind = body.kind;
    if (body.jurisdiction !== undefined) patch.jurisdiction = body.jurisdiction;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    const [row] = Object.keys(patch).length
      ? await getDb().update(watchFeeds).set(patch).where(eq(watchFeeds.id, feed.id)).returning()
      : [feed];
    await this.audit.log(auth, 'watch.feed_update', { type: 'watch_feed', id }, { op: 'update', fields: Object.keys(patch) });
    const [{ itemCount }] = await getDb().select({ itemCount: this.watch.itemCountSql() }).from(watchFeeds).where(eq(watchFeeds.id, id));
    return feedDto(row!, itemCount);
  }

  @Delete('feeds/:id')
  @HttpCode(204)
  @Roles('owner', 'admin')
  async deleteFeed(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const feed = await this.ownFeed(auth, id);
    const db = getDb();
    // Remove the feed from every profile in this workspace, then delete it (items and matches cascade).
    await db.update(watchProfiles)
      .set({ feedIds: sql`${watchProfiles.feedIds} - ${feed.id}::text` })
      .where(and(eq(watchProfiles.workspaceId, auth.workspace.id), sql`${watchProfiles.feedIds} ? ${feed.id}::text`));
    await db.delete(watchFeeds).where(eq(watchFeeds.id, feed.id));
    await this.audit.log(auth, 'watch.feed_update', { type: 'watch_feed', id }, { op: 'delete', name: feed.name });
  }

  @Post('feeds/:id/refresh')
  @HttpCode(202)
  @Roles('owner', 'admin')
  async refreshFeed(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: true }> {
    const feed = await this.ownFeed(auth, id, { allowSystem: true });
    if (!feed.enabled) throw new BadRequestException('Enable the feed before refreshing it');
    if (!(await tryLock('watch:refresh:' + feed.id, 60))) {
      throw new ConflictException('This feed was refreshed in the last minute');
    }
    await safeEnqueue({ action: 'fetch', feedId: feed.id });
    await this.audit.log(auth, 'watch.feed_update', { type: 'watch_feed', id }, { op: 'refresh' });
    return { queued: true };
  }

  /** Workspace feeds are editable by admins; built-in feeds are shared by every workspace and are read-only. */
  private async ownFeed(auth: AuthContext, id: string, opts: { allowSystem?: boolean } = {}): Promise<typeof watchFeeds.$inferSelect> {
    assertUuid(id, 'Feed');
    const [feed] = await getDb().select().from(watchFeeds).where(and(eq(watchFeeds.id, id), feedVisibility(auth.workspace.id))).limit(1);
    if (!feed) throw new NotFoundException('Feed not found');
    if (feed.workspaceId === null && !opts.allowSystem) throw new ForbiddenException('Built-in feeds are read-only');
    return feed;
  }

  // ───────────── profiles ─────────────

  @Get('profiles')
  async listProfiles(@Auth() auth: AuthContext): Promise<WatchProfileDTO[]> {
    notGuest(auth);
    const db = getDb();
    const profiles = await db.select().from(watchProfiles)
      .where(and(eq(watchProfiles.workspaceId, auth.workspace.id), eq(watchProfiles.ownerId, auth.user.id)))
      .orderBy(asc(watchProfiles.createdAt));
    const counts = await countMatches(profiles.map((p) => p.id));
    return profiles.map((p) => profileDto(p, counts.get(p.id) ?? { newCount: 0, highCount: 0 }));
  }

  @Post('profiles')
  async createProfile(@Auth() auth: AuthContext, @ZBody(CreateWatchProfileSchema) body: z.infer<typeof CreateWatchProfileSchema>): Promise<WatchProfileDTO> {
    notGuest(auth);
    await this.assertFeedsVisible(auth, body.feedIds);
    const gapProjectIds = await this.gapProjects(auth, body.gapProjectIds); // Phase 8 - H
    const [row] = await getDb().insert(watchProfiles).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name, description: body.description,
      feedIds: [...new Set(body.feedIds)], digest: body.digest, metadata: gapProjectIds.length ? { gapProjectIds } : {},
    }).returning();
    await this.audit.log(auth, 'watch.profile_update', { type: 'watch_profile', id: row!.id }, { op: 'create', feeds: body.feedIds.length });
    await safeEnqueue({ action: 'score', profileId: row!.id });
    return profileDto(row!, { newCount: 0, highCount: 0 });
  }

  @Patch('profiles/:id')
  async updateProfile(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateWatchProfileSchema) body: z.infer<typeof UpdateWatchProfileSchema>): Promise<WatchProfileDTO> {
    const profile = await this.ownProfile(auth, id);
    if (body.feedIds) await this.assertFeedsVisible(auth, body.feedIds);
    const patch: Partial<typeof watchProfiles.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.digest !== undefined) patch.digest = body.digest;
    if (body.feedIds !== undefined) patch.feedIds = [...new Set(body.feedIds)];
    const feedsChanged = body.feedIds !== undefined && JSON.stringify([...new Set(body.feedIds)].sort()) !== JSON.stringify([...(profile.feedIds ?? [])].sort());
    if (feedsChanged) {
      // Items from newly added feeds must be scored, so reset the watermark.
      (patch as Record<string, unknown>).metadata = sql`${watchProfiles.metadata} - 'scoredThrough'`;
    }
    let [row] = Object.keys(patch).length
      ? await getDb().update(watchProfiles).set({ ...patch }).where(eq(watchProfiles.id, profile.id)).returning()
      : [profile];
    if (body.gapProjectIds !== undefined) { // Phase 8 - H: projects searched for gap findings
      const gapProjectIds = await this.gapProjects(auth, body.gapProjectIds);
      [row] = await getDb().update(watchProfiles).set({ metadata: sql`jsonb_set(${watchProfiles.metadata}, '{gapProjectIds}', ${JSON.stringify(gapProjectIds)}::jsonb, true)` })
        .where(eq(watchProfiles.id, profile.id)).returning();
    }
    await this.audit.log(auth, 'watch.profile_update', { type: 'watch_profile', id }, { op: 'update', fields: Object.keys(patch).filter((k) => k !== 'metadata') });
    if (feedsChanged || body.description !== undefined) await safeEnqueue({ action: 'score', profileId: profile.id });
    const counts = await countMatches([profile.id]);
    return profileDto(row!, counts.get(profile.id) ?? { newCount: 0, highCount: 0 });
  }

  @Delete('profiles/:id')
  @HttpCode(204)
  async deleteProfile(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const profile = await this.ownProfile(auth, id);
    await getDb().delete(watchProfiles).where(eq(watchProfiles.id, profile.id));
    await this.audit.log(auth, 'watch.profile_update', { type: 'watch_profile', id }, { op: 'delete' });
  }

  private async ownProfile(auth: AuthContext, id: string): Promise<WatchProfileRow> {
    notGuest(auth);
    assertUuid(id, 'Profile');
    const [profile] = await getDb().select().from(watchProfiles)
      .where(and(eq(watchProfiles.id, id), eq(watchProfiles.workspaceId, auth.workspace.id), eq(watchProfiles.ownerId, auth.user.id)))
      .limit(1);
    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  /** Phase 8 - H: the caller must be able to read every project used for gap analysis. */
  private async gapProjects(auth: AuthContext, ids: string[] | undefined): Promise<string[]> {
    const unique = [...new Set(ids ?? [])];
    for (const id of unique) await this.access.project(auth, id, 'view');
    return unique;
  }

  private async assertFeedsVisible(auth: AuthContext, feedIds: string[]): Promise<void> {
    const unique = [...new Set(feedIds)];
    const rows = await getDb().select({ id: watchFeeds.id }).from(watchFeeds)
      .where(and(inArray(watchFeeds.id, unique), feedVisibility(auth.workspace.id)));
    if (rows.length !== unique.length) throw new BadRequestException('One or more feeds do not exist in this workspace');
  }

  // ───────────── items & matches ─────────────

  @Get('items')
  async listItems(@Auth() auth: AuthContext, @ZQuery(WatchItemsQuerySchema) query: z.infer<typeof WatchItemsQuerySchema>): Promise<Paginated<WatchItemDTO>> {
    notGuest(auth);
    const conds = [
      eq(watchProfiles.workspaceId, auth.workspace.id),
      eq(watchProfiles.ownerId, auth.user.id),
      feedVisibility(auth.workspace.id),
    ];
    if (query.profileId) conds.push(eq(watchMatches.profileId, query.profileId));
    if (query.relevance) conds.push(eq(watchMatches.relevance, query.relevance));
    conds.push(query.status ? eq(watchMatches.status, query.status) : ne(watchMatches.status, 'dismissed'));
    const q = query.q?.trim();
    if (q) {
      const like = likePattern(q);
      conds.push(or(ilike(watchItems.title, like), ilike(watchItems.summary, like))!);
    }
    const limit = Math.min(Math.max(Number.parseInt(query.limit ?? String(WATCH_PAGE), 10) || WATCH_PAGE, 1), 200);
    const offset = Math.max(Number.parseInt(query.cursor ?? '0', 10) || 0, 0);
    const rows = await getDb().select({ match: watchMatches, item: watchItems, feed: watchFeeds, profile: watchProfiles })
      .from(watchMatches)
      .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId))
      .innerJoin(watchItems, eq(watchItems.id, watchMatches.itemId))
      .innerJoin(watchFeeds, eq(watchFeeds.id, watchItems.feedId))
      .where(and(...conds))
      .orderBy(desc(sql`coalesce(${watchItems.publishedAt}, ${watchItems.fetchedAt})`), desc(watchMatches.createdAt), desc(watchMatches.id))
      .limit(limit + 1)
      .offset(offset);
    const page = rows.slice(0, limit);
    return {
      items: page.map(itemListDto),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  @Get('items/:id')
  async getItem(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WatchItemDetailDTO> {
    notGuest(auth);
    assertUuid(id, 'Item');
    const row = await loadOwnedItem(auth, id);
    if (!row) throw new NotFoundException('Item not found');
    const matches = await getDb().select({ match: watchMatches, profileName: watchProfiles.name }).from(watchMatches)
      .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId))
      .where(and(eq(watchMatches.itemId, id), eq(watchProfiles.ownerId, auth.user.id), eq(watchProfiles.workspaceId, auth.workspace.id)));
    return itemDetailDto(row.item, row.feed, matches);
  }

  @Patch('matches/:id')
  async updateMatch(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateWatchMatchSchema) body: z.infer<typeof UpdateWatchMatchSchema>): Promise<WatchItemDTO> {
    notGuest(auth);
    assertUuid(id, 'Match');
    const [found] = await getDb().select({ match: watchMatches, profile: watchProfiles }).from(watchMatches)
      .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId))
      .where(and(eq(watchMatches.id, id), eq(watchProfiles.ownerId, auth.user.id), eq(watchProfiles.workspaceId, auth.workspace.id)))
      .limit(1);
    if (!found) throw new NotFoundException('Match not found');
    await getDb().update(watchMatches).set({ status: body.status }).where(eq(watchMatches.id, id));
    await this.audit.log(auth, 'watch.item_action', { type: 'watch_match', id }, { action: 'status', status: body.status });
    const row = await loadOwnedItem(auth, found.match.itemId, found.profile.id);
    if (!row) throw new NotFoundException('Match not found');
    return itemListDto({ match: { ...found.match, status: body.status }, item: row.item, feed: row.feed, profile: row.profile });
  }

  @Post('items/:id/draft-email')
  @HttpCode(200)
  async draftEmail(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(DraftWatchEmailSchema) body: z.infer<typeof DraftWatchEmailSchema>): Promise<WatchEmailDraftDTO> {
    notGuest(auth);
    assertUuid(id, 'Item');
    const row = await loadOwnedItem(auth, id, body.profileId);
    if (!row) throw new NotFoundException('Item not found');
    const drafted = await ai().draftWatchClientEmail({
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      allowedModelTiers: auth.workspace.settings.allowedModelTiers,
      profileDescription: `${row.profile.name}. ${row.profile.description}`,
      item: {
        title: row.item.title, url: row.item.url, summary: row.item.summary, content: row.item.content,
        feedName: row.feed.name, publishedAt: row.item.publishedAt ? row.item.publishedAt.toISOString() : null,
      },
    });
    await this.audit.log(auth, 'watch.item_action', { type: 'watch_item', id }, { action: 'draft_email' });
    return drafted;
  }

  @Post('items/:id/save-to-vault')
  async saveToVault(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SaveWatchToVaultSchema) body: z.infer<typeof SaveWatchToVaultSchema>): Promise<FileDTO> {
    notGuest(auth);
    assertUuid(id, 'Item');
    const row = await loadOwnedItem(auth, id);
    if (!row) throw new NotFoundException('Item not found');
    await this.access.project(auth, body.projectId, 'edit');
    const date = row.item.publishedAt ? row.item.publishedAt.toISOString().slice(0, 10) : 'unknown date';
    const md = [
      `# ${row.item.title}`,
      '',
      `Source: ${row.feed.name}${row.feed.jurisdiction ? ` (${row.feed.jurisdiction})` : ''}`,
      `Published: ${date}`,
      `Link: ${row.item.url}`,
      `Relevance for "${row.profile.name}": ${row.match.relevance}. ${row.match.rationale}`.trim(),
      '',
      row.item.content || row.item.summary,
      '',
    ].join('\n');
    const name = `Watch - ${row.item.title}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').slice(0, 110).trim() + '.md';
    const saved = await retrieval().saveUpload({
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      projectId: body.projectId,
      name,
      mimeType: 'text/markdown',
      buffer: Buffer.from(md, 'utf8'),
    });
    try {
      await enqueueIngest({ fileId: saved.id });
    } catch (err) {
      logger.warn(`could not enqueue ingest for ${saved.id}: ${(err as Error).message}`);
    }
    await getDb().update(watchMatches).set({ status: 'saved' })
      .where(and(eq(watchMatches.itemId, id), inArray(watchMatches.profileId, [row.profile.id])));
    await this.audit.log(auth, 'watch.item_action', { type: 'file', id: saved.id }, { action: 'save_to_vault', projectId: body.projectId });
    return toFileDTO(saved);
  }
}

/**
 * https only, and no local or private hosts (the worker fetches these URLs). Phase 11 — S1 (F4): the host's DNS
 * answer must be public too. A name that does not resolve yet is accepted here; the worker re-checks DNS and every
 * redirect hop on each fetch.
 */
async function assertFeedUrlOrThrow(url: string): Promise<void> {
  try {
    await ai().assertWatchFeedUrlResolved(url);
  } catch (err) {
    const msg = (err as Error).message;
    if (/Could not resolve/.test(msg)) return;
    throw new BadRequestException(msg);
  }
}

/** Match counts per profile (new and high relevance). */
async function countMatches(profileIds: string[]): Promise<Map<string, { newCount: number; highCount: number }>> {
  const out = new Map<string, { newCount: number; highCount: number }>();
  if (profileIds.length === 0) return out;
  const rows = await getDb().select({
    profileId: watchMatches.profileId,
    newCount: sql<number>`count(*) filter (where ${watchMatches.status} = 'new')::int`,
    highCount: sql<number>`count(*) filter (where ${watchMatches.relevance} = 'high' and ${watchMatches.status} <> 'dismissed')::int`,
  }).from(watchMatches).where(inArray(watchMatches.profileId, profileIds)).groupBy(watchMatches.profileId);
  for (const r of rows) out.set(r.profileId, { newCount: r.newCount, highCount: r.highCount });
  return out;
}

