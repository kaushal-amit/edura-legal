// Phase 8 - H2: runs and stores the gap analysis for one watch match (used by the worker and by the on-demand API endpoint).
import { and, eq, getDb, isNull, inArray, projects, watchFeeds, watchGapFindings, watchItems, watchMatches, watchProfiles, workspaces } from '@edura/db';
import type { ModelTier } from '@edura/shared';
import { analyzeWatchGap } from './gap.js';

export type WatchGapRow = typeof watchGapFindings.$inferSelect;

/** Project ids configured on a profile (metadata.gapProjectIds). */
export function profileGapProjects(metadata: unknown): string[] {
  const v = (metadata as { gapProjectIds?: unknown } | null)?.gapProjectIds;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Runs the analysis for a match and upserts watch_gap_findings. Never throws for model errors: the row becomes 'failed'. */
export async function runWatchGapForMatch(matchId: string): Promise<WatchGapRow | null> {
  const db = getDb();
  const [row] = await db.select({ match: watchMatches, item: watchItems, feed: watchFeeds, profile: watchProfiles })
    .from(watchMatches)
    .innerJoin(watchProfiles, eq(watchProfiles.id, watchMatches.profileId))
    .innerJoin(watchItems, eq(watchItems.id, watchMatches.itemId))
    .innerJoin(watchFeeds, eq(watchFeeds.id, watchItems.feedId))
    .where(eq(watchMatches.id, matchId)).limit(1);
  if (!row) return null;
  const { match, item, feed, profile } = row;
  const configured = profileGapProjects(profile.metadata);
  const live = configured.length
    ? await db.select({ id: projects.id }).from(projects)
      .where(and(inArray(projects.id, configured), eq(projects.workspaceId, profile.workspaceId), isNull(projects.deletedAt)))
    : [];
  const projectIds = live.map((p) => p.id);
  const base = { workspaceId: profile.workspaceId, matchId: match.id, profileId: profile.id, itemId: item.id, projectIds };
  const upsert = async (v: Partial<typeof watchGapFindings.$inferInsert>) => {
    const [saved] = await db.insert(watchGapFindings).values({ ...base, ...v })
      .onConflictDoUpdate({ target: watchGapFindings.matchId, set: { ...v, projectIds } }).returning();
    return saved!;
  };
  if (!projectIds.length) {
    return upsert({ status: 'skipped', summary: '', findings: [], error: 'No policy or contract projects are configured for this profile.', ranAt: new Date() });
  }
  await upsert({ status: 'pending', error: null });
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, profile.workspaceId)).limit(1);
  const tiers = (ws?.settings as { allowedModelTiers?: ModelTier[] } | null)?.allowedModelTiers;
  try {
    const out = await analyzeWatchGap({
      workspaceId: profile.workspaceId, userId: profile.ownerId, allowedModelTiers: Array.isArray(tiers) && tiers.length ? tiers : undefined, projectIds,
      profile: { name: profile.name, description: profile.description },
      item: { title: item.title, summary: item.summary, content: item.content, url: item.url, feedName: feed.name },
    });
    return upsert({ status: 'done', summary: out.summary, findings: out.findings, error: null, ranAt: new Date(), metadata: { passages: out.passages } });
  } catch (err) {
    return upsert({ status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 500), ranAt: new Date() });
  }
}
