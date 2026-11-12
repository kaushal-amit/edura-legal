import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, eq, getDb, isNull, or, sql, watchFeeds, watchItems, watchMatches, watchProfiles } from '@edura/db';
import type { WatchFeedDTO, WatchFeedKind, WatchItemDetailDTO, WatchItemDTO, WatchProfileDTO, WatchRelevance } from '@edura/shared';
import { iso } from '../common/mappers.js';
import type { AuthContext } from '../common/types.js';

/**
 * Built-in feeds (workspaceId null), seeded on boot. Each URL was fetched for real during development.
 * FTC press releases returned a bot-check page and EUR-Lex returned 404 at verification, so they are not seeded.
 */
export const SYSTEM_WATCH_FEEDS: { name: string; url: string; kind: WatchFeedKind; jurisdiction: string }[] = [
  { name: 'Federal Register: newest documents', url: 'https://www.federalregister.gov/api/v1/documents.json?order=newest&per_page=50', kind: 'federal_register', jurisdiction: 'US' },
  { name: 'SEC press releases', url: 'https://www.sec.gov/news/pressreleases.rss', kind: 'rss', jurisdiction: 'US' },
  { name: 'European Commission press releases', url: 'https://ec.europa.eu/commission/presscorner/api/rss?language=en', kind: 'rss', jurisdiction: 'EU' },
  { name: 'UK Financial Conduct Authority news', url: 'https://www.fca.org.uk/news/rss.xml', kind: 'rss', jurisdiction: 'UK' },
];

export type WatchFeedRow = typeof watchFeeds.$inferSelect;
export type WatchProfileRow = typeof watchProfiles.$inferSelect;

/** Escapes LIKE wildcards in user search text. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function feedDto(f: WatchFeedRow, itemCount: number): WatchFeedDTO {
  return {
    id: f.id,
    name: f.name,
    url: f.url,
    kind: f.kind,
    jurisdiction: f.jurisdiction,
    enabled: f.enabled,
    system: f.workspaceId === null,
    lastFetchedAt: f.lastFetchedAt ? iso(f.lastFetchedAt) : null,
    lastError: f.lastError,
    itemCount,
  };
}

export function profileDto(p: WatchProfileRow, counts: { newCount: number; highCount: number }): WatchProfileDTO {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    feedIds: p.feedIds ?? [],
    digest: p.digest,
    lastDigestAt: p.lastDigestAt ? iso(p.lastDigestAt) : null,
    gapProjectIds: Array.isArray((p.metadata as { gapProjectIds?: unknown } | null)?.gapProjectIds) ? (p.metadata as { gapProjectIds: string[] }).gapProjectIds : [], // Phase 8 - H
    newCount: counts.newCount,
    highCount: counts.highCount,
    createdAt: iso(p.createdAt),
  };
}

/** A feed is visible to a workspace when it is built in or belongs to that workspace. */
export function feedVisible(f: { workspaceId: string | null }, workspaceId: string): boolean {
  return f.workspaceId === null || f.workspaceId === workspaceId;
}

export const feedVisibility = (workspaceId: string) =>
  or(isNull(watchFeeds.workspaceId), eq(watchFeeds.workspaceId, workspaceId));

/** Items the caller can open: a match on one of their own profiles, in a feed the workspace can see. */
export async function loadOwnedItem(auth: AuthContext, itemId: string, profileId?: string) {
  const db = getDb();
  const conds = [
    eq(watchMatches.itemId, itemId),
    eq(watchProfiles.ownerId, auth.user.id),
    eq(watchProfiles.workspaceId, auth.workspace.id),
  ];
  if (profileId) conds.push(eq(watchProfiles.id, profileId));
  const [row] = await db.select({
    item: watchItems,
    feed: watchFeeds,
    match: watchMatches,
    profile: watchProfiles,
  })
    .from(watchMatches)
    .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId))
    .innerJoin(watchItems, eq(watchItems.id, watchMatches.itemId))
    .innerJoin(watchFeeds, eq(watchFeeds.id, watchItems.feedId))
    .where(and(...conds, feedVisibility(auth.workspace.id)))
    .limit(1);
  return row ?? null;
}

export function itemDetailDto(
  item: typeof watchItems.$inferSelect,
  feed: WatchFeedRow,
  matches: { match: typeof watchMatches.$inferSelect; profileName: string }[],
): WatchItemDetailDTO {
  return {
    id: item.id,
    feedId: feed.id,
    feedName: feed.name,
    jurisdiction: feed.jurisdiction,
    title: item.title,
    url: item.url,
    summary: item.summary,
    content: item.content.slice(0, 20_000),
    publishedAt: item.publishedAt ? iso(item.publishedAt) : null,
    fetchedAt: iso(item.fetchedAt),
    matches: matches.map(({ match, profileName }) => ({
      matchId: match.id, profileId: match.profileId, profileName, relevance: match.relevance as WatchRelevance, rationale: match.rationale, status: match.status,
    })),
  };
}

export function itemListDto(
  row: { match: typeof watchMatches.$inferSelect; item: typeof watchItems.$inferSelect; feed: WatchFeedRow; profile: WatchProfileRow },
): WatchItemDTO {
  return {
    matchId: row.match.id,
    profileId: row.profile.id,
    profileName: row.profile.name,
    relevance: row.match.relevance as WatchRelevance,
    rationale: row.match.rationale,
    status: row.match.status,
    createdAt: iso(row.match.createdAt),
    item: {
      id: row.item.id,
      feedId: row.feed.id,
      feedName: row.feed.name,
      jurisdiction: row.feed.jurisdiction,
      title: row.item.title,
      url: row.item.url,
      summary: row.item.summary,
      publishedAt: row.item.publishedAt ? iso(row.item.publishedAt) : null,
      fetchedAt: iso(row.item.fetchedAt),
    },
  };
}

/** Seeds the built-in feeds on boot (idempotent: matched by URL among workspaceId null rows). */
@Injectable()
export class WatchService implements OnModuleInit {
  private readonly logger = new Logger('Watch');

  async onModuleInit(): Promise<void> {
    try {
      await this.seedSystemFeeds();
    } catch (err) {
      this.logger.warn(`could not seed watch feeds: ${(err as Error).message}`);
    }
  }

  async seedSystemFeeds(): Promise<number> {
    const db = getDb();
    let changed = 0;
    for (const def of SYSTEM_WATCH_FEEDS) {
      const [existing] = await db.select().from(watchFeeds)
        .where(and(isNull(watchFeeds.workspaceId), eq(watchFeeds.url, def.url))).limit(1);
      if (!existing) {
        await db.insert(watchFeeds).values({ workspaceId: null, name: def.name, url: def.url, kind: def.kind, jurisdiction: def.jurisdiction });
        changed++;
      } else if (existing.name !== def.name || existing.kind !== def.kind || existing.jurisdiction !== def.jurisdiction) {
        await db.update(watchFeeds).set({ name: def.name, kind: def.kind, jurisdiction: def.jurisdiction }).where(eq(watchFeeds.id, existing.id));
        changed++;
      }
    }
    return changed;
  }

  /** Item count per feed (sub-select used by the feed list). */
  itemCountSql() {
    return sql<number>`(select count(*)::int from watch_items wi where wi.feed_id = ${watchFeeds.id})`;
  }
}
