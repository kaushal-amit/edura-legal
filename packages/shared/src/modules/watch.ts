// Phase 2 — Watch (horizon scanning). Zod request schemas + response DTOs for this module.
import { z } from 'zod';
import type { FileDTO } from '../dto.js';

export const WATCH_FEED_KINDS = ['rss', 'atom', 'federal_register', 'json'] as const;
export type WatchFeedKind = (typeof WATCH_FEED_KINDS)[number];

/** Stored relevance values. 'none' is never stored (it is skipped). */
export const WATCH_RELEVANCE = ['high', 'medium', 'low'] as const;
export type WatchRelevance = (typeof WATCH_RELEVANCE)[number];

export const WATCH_MATCH_STATUSES = ['new', 'read', 'dismissed', 'saved'] as const;
export type WatchMatchStatus = (typeof WATCH_MATCH_STATUSES)[number];

export const WATCH_DIGESTS = ['off', 'daily', 'weekly'] as const;
export type WatchDigest = (typeof WATCH_DIGESTS)[number];

const httpsUrl = z.string().trim().min(8).max(2000).refine((u) => /^https:\/\/[^\s]+$/i.test(u), 'Feed URLs must start with https://');

// ---------- Feeds ----------
export const CreateWatchFeedSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: httpsUrl,
  kind: z.enum(WATCH_FEED_KINDS).default('rss'),
  jurisdiction: z.string().trim().max(60).default(''),
});
export const UpdateWatchFeedSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  url: httpsUrl.optional(),
  kind: z.enum(WATCH_FEED_KINDS).optional(),
  jurisdiction: z.string().trim().max(60).optional(),
  enabled: z.boolean().optional(),
});

export interface WatchFeedDTO {
  id: string;
  name: string;
  url: string;
  kind: WatchFeedKind;
  jurisdiction: string;
  enabled: boolean;
  /** Built-in feeds (workspaceId null) are read-only for workspace admins. */
  system: boolean;
  lastFetchedAt: string | null;
  lastError: string | null;
  itemCount: number;
}

// ---------- Profiles ----------
export const CreateWatchProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** Free text: topics, clients, practice areas, jurisdictions. Used for relevance scoring. */
  description: z.string().trim().min(3).max(2000),
  feedIds: z.array(z.string().uuid()).min(1).max(50),
  digest: z.enum(WATCH_DIGESTS).default('daily'),
  /** Phase 8 - H: Vault projects (policies, contracts) searched for gap findings on relevant items. Empty = no gap analysis. */
  gapProjectIds: z.array(z.string().uuid()).max(20).optional(),
});
export const UpdateWatchProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(3).max(2000).optional(),
  feedIds: z.array(z.string().uuid()).min(1).max(50).optional(),
  digest: z.enum(WATCH_DIGESTS).optional(),
  gapProjectIds: z.array(z.string().uuid()).max(20).optional(),
});

export interface WatchProfileDTO {
  id: string;
  name: string;
  description: string;
  feedIds: string[];
  digest: WatchDigest;
  lastDigestAt: string | null;
  /** Phase 8 - H: projects searched for gap findings. */
  gapProjectIds: string[];
  /** Matches with status 'new'. */
  newCount: number;
  /** Matches with relevance 'high' that are not dismissed. */
  highCount: number;
  createdAt: string;
}

// ---------- Items & matches ----------
export const WatchItemsQuerySchema = z.object({
  profileId: z.string().uuid().optional(),
  relevance: z.enum(WATCH_RELEVANCE).optional(),
  status: z.enum(WATCH_MATCH_STATUSES).optional(),
  q: z.string().max(200).optional(),
  cursor: z.string().max(20).optional(),
  limit: z.string().max(3).optional(),
});
export const UpdateWatchMatchSchema = z.object({ status: z.enum(WATCH_MATCH_STATUSES) });
export const DraftWatchEmailSchema = z.object({ profileId: z.string().uuid().optional() });
export const SaveWatchToVaultSchema = z.object({ projectId: z.string().uuid() });

export interface WatchItemDTO {
  matchId: string;
  profileId: string;
  profileName: string;
  relevance: WatchRelevance;
  rationale: string;
  status: WatchMatchStatus;
  createdAt: string;
  item: {
    id: string;
    feedId: string;
    feedName: string;
    jurisdiction: string;
    title: string;
    url: string;
    summary: string;
    publishedAt: string | null;
    fetchedAt: string;
  };
}

export interface WatchItemDetailDTO {
  id: string;
  feedId: string;
  feedName: string;
  jurisdiction: string;
  title: string;
  url: string;
  summary: string;
  /** Full text from the feed (truncated to 20k characters). */
  content: string;
  publishedAt: string | null;
  fetchedAt: string;
  matches: { matchId: string; profileId: string; profileName: string; relevance: WatchRelevance; rationale: string; status: WatchMatchStatus }[];
}

export interface WatchEmailDraftDTO {
  subject: string;
  body: string;
}

export type WatchSaveToVaultDTO = FileDTO;
