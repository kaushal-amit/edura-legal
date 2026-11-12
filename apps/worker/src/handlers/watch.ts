import type { Job } from 'bullmq';
import pino from 'pino';
import {
  and, desc, eq, getDb, gt, gte, inArray, isNull, lt, notify, or, sql, watchFeeds, watchItems, watchMatches, watchProfiles,
  workspaces, type NotificationRow,
} from '@edura/db';
import { channel, enqueueWatch, publish, tryLock, type WatchJob } from '@edura/queue';
import {
  fetchWatchFeed, parseWatchFeed, profileGapProjects, runWatchGapForMatch, scoreWatchItems, summarizeWatchDigest, WATCH_SCORE_BATCH,
  watchGapAllowed, // Phase 11 — B3
} from '@edura/ai';
import type { ModelTier, WatchDigest, WatchRelevance } from '@edura/shared';

// Phase 2 — Watch worker. Owned by the Watch agent.
// process(): consumer for the 'watch' queue (fetch | score | digest), registered in main.ts.
// tick(): about once a minute under a Redis lock. It only enqueues work (and sets short locks so work is not duplicated).

// `process` is also the exported job consumer below, so read the global explicitly.
const log = pino({ name: 'edura-watch', level: globalThis.process.env.LOG_LEVEL ?? 'info' });

/** Feeds are refreshed every 30 minutes. */
const FETCH_EVERY_MS = 30 * 60 * 1000;
/** Items published longer ago than this are not scored (they are not horizon news). */
const SCORE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Lookback for the first scoring pass of a profile. */
const SCORE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const SCORE_CANDIDATE_LIMIT = 200;
const DIGEST_EVERY_MS: Record<Exclude<WatchDigest, 'off'>, number> = {
  daily: 23 * 60 * 60 * 1000,
  weekly: 6.5 * 24 * 60 * 60 * 1000,
};
const DIGEST_ITEM_LIMIT = 30;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const publishNotification = (userId: string, row: NotificationRow) =>
  publish(channel.notifications(userId), { type: 'notification', notification: row });

function tiersOf(settings: unknown): ModelTier[] | undefined {
  const t = (settings as { allowedModelTiers?: ModelTier[] } | null)?.allowedModelTiers;
  return Array.isArray(t) && t.length ? t : undefined;
}

// ───────────────────────── process ─────────────────────────

export async function process(job: Job<WatchJob>): Promise<void> {
  const { action, feedId, profileId, matchId } = job.data;
  if (action === 'gap') { // Phase 8 - H: gap analysis of one relevant match
    if (!matchId) throw new Error('gap job without matchId');
    // Phase 11 — B3: gap analysis is a preview feature; skip it while it is off for the profile's owner.
    if (!(await watchGapAllowed(matchId))) return;
    await runWatchGapForMatch(matchId);
    return;
  }
  if (action === 'fetch') {
    if (!feedId) throw new Error('fetch job without feedId');
    await fetchFeed(feedId);
    return;
  }
  if (action === 'score') {
    if (profileId) {
      await scoreProfile(profileId);
      return;
    }
    if (feedId) {
      const db = getDb();
      const profiles = await db.select({ id: watchProfiles.id }).from(watchProfiles)
        .where(sql`${watchProfiles.feedIds} ? ${feedId}::text`);
      for (const p of profiles) await scoreProfile(p.id);
    }
    return;
  }
  if (action === 'digest') {
    if (!profileId) throw new Error('digest job without profileId');
    await digestProfile(profileId);
    return;
  }
  throw new Error(`unknown watch action ${String(action)}`);
}

/**
 * Fetch one feed, upsert its items (deduped on guid per feed), then enqueue scoring for the profiles
 * that include the feed. A failure is stored in lastError and never thrown, so the worker keeps running.
 */
export async function fetchFeed(feedId: string): Promise<void> {
  const db = getDb();
  const [feed] = await db.select().from(watchFeeds).where(eq(watchFeeds.id, feedId)).limit(1);
  if (!feed || !feed.enabled) return;
  const startedAt = new Date();
  try {
    const body = await fetchWatchFeed(feed.url);
    const parsed = parseWatchFeed(feed.kind, body);
    let inserted = 0;
    if (parsed.length) {
      const rows = await db.insert(watchItems).values(parsed.map((p) => ({
        feedId: feed.id,
        guid: p.guid.slice(0, 2000),
        title: (p.title || '(untitled)').slice(0, 500),
        url: p.url.slice(0, 2000),
        summary: p.summary,
        content: p.content,
        publishedAt: p.publishedAt,
        fetchedAt: startedAt,
      }))).onConflictDoNothing({ target: [watchItems.feedId, watchItems.guid] }).returning({ id: watchItems.id });
      inserted = rows.length;
    }
    await db.update(watchFeeds).set({ lastFetchedAt: startedAt, lastError: null }).where(eq(watchFeeds.id, feed.id));
    log.info({ feedId, parsed: parsed.length, inserted }, 'watch feed fetched');
    if (inserted > 0) await enqueueScore(feed.id);
  } catch (err) {
    const message = errMsg(err).slice(0, 500);
    log.warn({ feedId, err: message }, 'watch feed fetch failed');
    await db.update(watchFeeds).set({ lastFetchedAt: startedAt, lastError: message }).where(eq(watchFeeds.id, feed.id));
  }
}

/** Queue scoring for a feed. A queue outage is logged only; the periodic sweep in tick() covers it later. */
async function enqueueScore(feedId: string): Promise<void> {
  try {
    await enqueueWatch({ action: 'score', feedId });
  } catch (err) {
    log.warn({ feedId, err: errMsg(err) }, 'could not enqueue watch scoring');
  }
}

/**
 * Score new items for one profile. Candidates are items from the profile's feeds that have no match yet.
 * The profile watermark (metadata.scoredThrough) keeps non-matching items from being scored again.
 */
export async function scoreProfile(profileId: string): Promise<void> {
  const db = getDb();
  const [profile] = await db.select().from(watchProfiles).where(eq(watchProfiles.id, profileId)).limit(1);
  if (!profile) return;
  const feedIds = profile.feedIds ?? [];
  if (feedIds.length === 0) return;
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, profile.workspaceId)).limit(1);
  const allowed = tiersOf(ws?.settings);

  const now = new Date();
  const meta = (profile.metadata ?? {}) as { scoredThrough?: string };
  const watermark = meta.scoredThrough ? new Date(meta.scoredThrough) : null;
  const lookback = new Date(now.getTime() - SCORE_LOOKBACK_MS);
  const since = watermark && !Number.isNaN(watermark.getTime()) && watermark > lookback ? watermark : lookback;
  const maxAge = new Date(now.getTime() - SCORE_MAX_AGE_MS);

  const candidates = await db.select({
    id: watchItems.id,
    title: watchItems.title,
    summary: watchItems.summary,
    content: watchItems.content,
    fetchedAt: watchItems.fetchedAt,
    feedName: watchFeeds.name,
    jurisdiction: watchFeeds.jurisdiction,
  }).from(watchItems)
    .innerJoin(watchFeeds, eq(watchFeeds.id, watchItems.feedId))
    .where(and(
      inArray(watchItems.feedId, feedIds),
      gt(watchItems.fetchedAt, since),
      or(isNull(watchItems.publishedAt), gte(watchItems.publishedAt, maxAge)),
      sql`not exists (select 1 from watch_matches m where m.profile_id = ${profile.id} and m.item_id = ${watchItems.id})`,
    ))
    .orderBy(watchItems.fetchedAt, watchItems.id)
    .limit(SCORE_CANDIDATE_LIMIT);

  const highIds: { id: string; title: string }[] = [];
  let matched = 0;
  for (let i = 0; i < candidates.length; i += WATCH_SCORE_BATCH) {
    const batch = candidates.slice(i, i + WATCH_SCORE_BATCH);
    const results = await scoreWatchItems({
      workspaceId: profile.workspaceId,
      userId: profile.ownerId,
      allowedModelTiers: allowed,
      profile: { name: profile.name, description: profile.description },
      items: batch.map((c) => ({
        id: c.id, title: c.title, summary: c.summary, content: c.content, feedName: c.feedName, jurisdiction: c.jurisdiction,
      })),
    });
    const keep = results.filter((r) => r.relevance !== 'none');
    if (keep.length) {
      const inserted = await db.insert(watchMatches).values(keep.map((r) => ({
        profileId: profile.id,
        itemId: r.id,
        relevance: r.relevance as WatchRelevance,
        rationale: r.rationale,
      }))).onConflictDoNothing({ target: [watchMatches.profileId, watchMatches.itemId] }).returning({ id: watchMatches.id, itemId: watchMatches.itemId });
      matched += inserted.length;
      // Phase 8 - H: relevant items get a gap analysis against the profile's policy / contract projects.
      if (profileGapProjects(profile.metadata).length) {
        const relevantIds = new Set(keep.filter((r) => r.relevance !== 'low').map((r) => r.id));
        for (const m of inserted.filter((x) => relevantIds.has(x.itemId))) {
          await enqueueWatch({ action: 'gap', matchId: m.id }).catch((err) => log.warn({ matchId: m.id, err: errMsg(err) }, 'could not enqueue gap analysis'));
        }
      }
      for (const r of keep) {
        if (r.relevance !== 'high') continue;
        const title = batch.find((c) => c.id === r.id)?.title ?? '';
        highIds.push({ id: r.id, title });
      }
    }
  }

  // Advance the watermark. When the candidate limit was hit, stop at the last candidate so the rest is picked up next run.
  const nextWatermark = candidates.length >= SCORE_CANDIDATE_LIMIT
    ? candidates[candidates.length - 1]!.fetchedAt
    : now;
  await db.update(watchProfiles)
    .set({ metadata: sql`jsonb_set(${watchProfiles.metadata}, '{scoredThrough}', to_jsonb(${nextWatermark.toISOString()}::text), true)` })
    .where(eq(watchProfiles.id, profile.id));

  if (highIds.length) {
    const n = highIds.length;
    await notify({
      workspaceId: profile.workspaceId,
      userIds: [profile.ownerId],
      kind: 'watch.high',
      title: `${n} high-relevance ${n === 1 ? 'item' : 'items'} for ${profile.name}`,
      body: highIds.slice(0, 3).map((h) => h.title).filter(Boolean).join(' · ') || 'Open Watch to review.',
      link: `/watch?profile=${profile.id}`,
    }, publishNotification);
  }
  log.info({ profileId, candidates: candidates.length, matched, high: highIds.length }, 'watch profile scored');
}

/** One digest: the medium and high matches since the last digest, summarised in one notification. */
export async function digestProfile(profileId: string): Promise<void> {
  const db = getDb();
  const [profile] = await db.select().from(watchProfiles).where(eq(watchProfiles.id, profileId)).limit(1);
  if (!profile || profile.digest === 'off') return;
  const now = new Date();
  const since = profile.lastDigestAt ?? profile.createdAt;
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, profile.workspaceId)).limit(1);

  const rows = await db.select({
    relevance: watchMatches.relevance,
    rationale: watchMatches.rationale,
    title: watchItems.title,
    url: watchItems.url,
  }).from(watchMatches)
    .innerJoin(watchItems, eq(watchItems.id, watchMatches.itemId))
    .where(and(
      eq(watchMatches.profileId, profile.id),
      inArray(watchMatches.relevance, ['high', 'medium']),
      sql`${watchMatches.status} <> 'dismissed'`,
      gt(watchMatches.createdAt, since),
    ))
    .orderBy(desc(watchMatches.createdAt))
    .limit(DIGEST_ITEM_LIMIT * 2);
  const items = rows
    .sort((a, b) => (a.relevance === b.relevance ? 0 : a.relevance === 'high' ? -1 : 1))
    .slice(0, DIGEST_ITEM_LIMIT)
    .map((r) => ({ title: r.title, relevance: r.relevance as WatchRelevance, rationale: r.rationale, url: r.url }));

  if (items.length > 0) {
    const summary = await summarizeWatchDigest({
      workspaceId: profile.workspaceId,
      userId: profile.ownerId,
      allowedModelTiers: tiersOf(ws?.settings),
      profileName: profile.name,
      items,
    });
    await notify({
      workspaceId: profile.workspaceId,
      userIds: [profile.ownerId],
      kind: 'watch.digest',
      title: `Watch digest: ${profile.name} (${items.length} ${items.length === 1 ? 'item' : 'items'})`,
      body: summary,
      link: `/watch?profile=${profile.id}`,
    }, publishNotification);
  }
  await db.update(watchProfiles).set({ lastDigestAt: now }).where(eq(watchProfiles.id, profile.id));
  log.info({ profileId, items: items.length }, 'watch digest run');
}

// ───────────────────────── tick ─────────────────────────

/** Enqueues due feed fetches, profile scoring sweeps and digests. Each enqueue is guarded by a short Redis lock. */
export async function tick(now: Date): Promise<void> {
  const db = getDb();

  const feeds = await db.select({ id: watchFeeds.id, lastFetchedAt: watchFeeds.lastFetchedAt }).from(watchFeeds)
    .where(and(eq(watchFeeds.enabled, true), or(isNull(watchFeeds.lastFetchedAt), lt(watchFeeds.lastFetchedAt, new Date(now.getTime() - FETCH_EVERY_MS)))))
    .limit(200);
  for (const f of feeds) {
    if (await tryLock(`watch:fetch:${f.id}`, 25 * 60)) await enqueueWatch({ action: 'fetch', feedId: f.id });
  }

  const profiles = await db.select({
    id: watchProfiles.id, digest: watchProfiles.digest, lastDigestAt: watchProfiles.lastDigestAt,
  }).from(watchProfiles).limit(500);
  const bucket = Math.floor(now.getTime() / (30 * 60 * 1000));
  for (const p of profiles) {
    // Periodic scoring sweep: catches items whose immediate scoring job failed.
    if (await tryLock(`watch:score:${p.id}:${bucket}`, 30 * 60)) await enqueueWatch({ action: 'score', profileId: p.id });
    if (p.digest === 'off') continue;
    const interval = DIGEST_EVERY_MS[p.digest];
    const due = !p.lastDigestAt || now.getTime() - p.lastDigestAt.getTime() >= interval;
    if (!due) continue;
    const period = Math.floor(now.getTime() / interval);
    if (await tryLock(`watch:digest:${p.id}:${period}`, Math.ceil(interval / 1000))) {
      await enqueueWatch({ action: 'digest', profileId: p.id });
    }
  }
}
