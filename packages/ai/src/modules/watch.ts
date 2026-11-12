// Phase 2 — Watch (horizon scanning) AI: relevance scoring, digests, client email drafts.
// Feed fetching and parsing live in ../watch/feeds.ts; they are re-exported here under Watch-prefixed names.
import type { ModelTier, WatchRelevance } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { keywordRelevance, leadText } from '../watch/relevance.js';
import { WATCH_SCORE_SYSTEM, WATCH_DIGEST_SYSTEM, WATCH_EMAIL_SYSTEM } from '../watch/prompts.js';

export { parseWatchFeed, fetchWatchFeed, assertWatchFeedUrl, assertWatchFeedUrlResolved, setWatchFetchForTesting, watchUserAgent, WATCH_MAX_ITEMS } from '../watch/feeds.js';
export type { WatchParsedItem } from '../watch/feeds.js';
export { keywordRelevance as watchKeywordRelevance } from '../watch/relevance.js';

/** Items per scoring call (the worker chunks larger batches). */
export const WATCH_SCORE_BATCH = 20;

/** Structured output for scoring. Every object is closed and every property required. */
export const WATCH_SCORE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'relevance', 'rationale'],
        properties: {
          id: { type: 'string' },
          relevance: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
          rationale: { type: 'string' },
        },
      },
    },
  },
} as const;

export interface WatchScoreItem {
  id: string;
  title: string;
  summary: string;
  content: string;
  feedName: string;
  jurisdiction?: string;
}

export interface WatchScoreResult {
  id: string;
  relevance: WatchRelevance | 'none';
  rationale: string;
}

/**
 * Score a batch of feed items against one profile. Returns one result per known item id; items the
 * model omits are returned as 'none'. Tier: fast (classification).
 */
export async function scoreWatchItems(a: {
  workspaceId: string;
  userId: string | null;
  allowedModelTiers?: ModelTier[];
  profile: { name: string; description: string };
  items: WatchScoreItem[];
}): Promise<WatchScoreResult[]> {
  const items = a.items.slice(0, WATCH_SCORE_BATCH);
  if (items.length === 0) return [];
  const profileText = `${a.profile.name}. ${a.profile.description}`;
  const mockResults = items.map((it) => {
    const k = keywordRelevance(profileText, `${it.title} ${it.summary} ${it.content.slice(0, 800)}`);
    return { id: it.id, relevance: k.relevance, rationale: k.rationale };
  });
  const body = items.map((it) => [
    `<item id="${it.id}" source="${escapeAttr(it.feedName)}"${it.jurisdiction ? ` jurisdiction="${escapeAttr(it.jurisdiction)}"` : ''}>`,
    `Title: ${it.title}`,
    `Summary: ${leadText(it.summary, 600)}`,
    `Text: ${leadText(it.content, 900)}`,
    '</item>',
  ].join('\n')).join('\n\n');
  const res = await callLLM({
    task: 'watch',
    tier: 'fast',
    model: modelFor('fast', a.allowedModelTiers),
    system: WATCH_SCORE_SYSTEM,
    messages: [{
      role: 'user',
      content: `<profile>\n${a.profile.name}\n${a.profile.description}\n</profile>\n\n<items>\n${body}\n</items>`,
    }],
    maxTokens: 2000,
    jsonSchema: WATCH_SCORE_SCHEMA as unknown as Record<string, unknown>,
    mock: { reply: { results: mockResults } },
  }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'watch' });

  const parsed = extractJson<{ results?: { id?: unknown; relevance?: unknown; rationale?: unknown }[] }>(res.text);
  const known = new Set(items.map((i) => i.id));
  const byId = new Map<string, WatchScoreResult>();
  for (const r of parsed?.results ?? []) {
    const id = String(r?.id ?? '');
    if (!known.has(id) || byId.has(id)) continue;
    const rel = String(r?.relevance ?? 'none');
    const relevance: WatchScoreResult['relevance'] = rel === 'high' || rel === 'medium' || rel === 'low' ? rel : 'none';
    byId.set(id, { id, relevance, rationale: String(r?.rationale ?? '').trim().slice(0, 400) });
  }
  return items.map((it) => byId.get(it.id) ?? { id: it.id, relevance: 'none', rationale: '' });
}

export const WATCH_DIGEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary'],
  properties: { summary: { type: 'string' } },
} as const;

/** One short LLM summary of the high and medium items for a digest notification. Tier: fast. */
export async function summarizeWatchDigest(a: {
  workspaceId: string;
  userId: string | null;
  allowedModelTiers?: ModelTier[];
  profileName: string;
  items: { title: string; relevance: WatchRelevance; rationale: string; url: string }[];
}): Promise<string> {
  const items = a.items.slice(0, 30);
  const mockSummary = items.length === 0
    ? `(mock) No new high or medium items for ${a.profileName}.`
    : `(mock) ${items.length} new ${items.length === 1 ? 'item' : 'items'} for ${a.profileName}. Top: ${items.slice(0, 3).map((i) => i.title).join('; ')}.`;
  const body = items.map((it, i) => `${i + 1}. [${it.relevance}] ${it.title} (${it.url})\n   ${it.rationale}`).join('\n');
  const res = await callLLM({
    task: 'watch',
    tier: 'fast',
    model: modelFor('fast', a.allowedModelTiers),
    system: WATCH_DIGEST_SYSTEM,
    messages: [{ role: 'user', content: `<profile>${a.profileName}</profile>\n<items>\n${body}\n</items>` }],
    maxTokens: 800,
    jsonSchema: WATCH_DIGEST_SCHEMA as unknown as Record<string, unknown>,
    mock: { reply: { summary: mockSummary } },
  }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'watch' });
  const parsed = extractJson<{ summary?: unknown }>(res.text);
  return String(parsed?.summary ?? mockSummary).trim().slice(0, 1500);
}

export const WATCH_EMAIL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['subject', 'body'],
  properties: { subject: { type: 'string' }, body: { type: 'string' } },
} as const;

/** A short client alert email based on one feed item. Tier: standard (drafting). */
export async function draftWatchClientEmail(a: {
  workspaceId: string;
  userId: string | null;
  allowedModelTiers?: ModelTier[];
  profileDescription: string;
  item: { title: string; url: string; summary: string; content: string; feedName: string; publishedAt: string | null };
}): Promise<{ subject: string; body: string }> {
  const lead = leadText(a.item.summary || a.item.content, 400);
  const date = a.item.publishedAt ? a.item.publishedAt.slice(0, 10) : 'recently';
  const mock = {
    subject: `(mock) Update: ${a.item.title}`.slice(0, 180),
    body: [
      '(mock) Draft for review. Replace the bracketed placeholders before sending.',
      '',
      'Dear [Client name],',
      '',
      `On ${date}, ${a.item.feedName} published the following: ${a.item.title}.`,
      '',
      lead,
      '',
      'What this may mean for you: [add your assessment here].',
      '',
      `Source: ${a.item.url}`,
      '',
      'Kind regards,',
      '[Your name]',
    ].join('\n'),
  };
  const res = await callLLM({
    task: 'watch',
    tier: 'standard',
    model: modelFor('standard', a.allowedModelTiers),
    system: WATCH_EMAIL_SYSTEM,
    messages: [{
      role: 'user',
      content: [
        `<client_interest>\n${a.profileDescription}\n</client_interest>`,
        `<item source="${escapeAttr(a.item.feedName)}" date="${escapeAttr(date)}" url="${escapeAttr(a.item.url)}">`,
        `Title: ${a.item.title}`,
        `Text: ${leadText(a.item.content || a.item.summary, 3000)}`,
        '</item>',
      ].join('\n'),
    }],
    maxTokens: 1200,
    jsonSchema: WATCH_EMAIL_SCHEMA as unknown as Record<string, unknown>,
    mock: { reply: mock },
  }, { workspaceId: a.workspaceId, userId: a.userId, feature: 'watch' });
  const parsed = extractJson<{ subject?: unknown; body?: unknown }>(res.text);
  const subject = String(parsed?.subject ?? mock.subject).trim().slice(0, 200) || mock.subject;
  const bodyText = String(parsed?.body ?? mock.body).trim().slice(0, 8000) || mock.body;
  return { subject, body: bodyText };
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
