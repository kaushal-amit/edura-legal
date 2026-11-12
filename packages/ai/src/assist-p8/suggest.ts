// Phase 8 — G (G16): typing suggestions for Assist. Cheap by design: keyword overlap between the draft prompt and each
// candidate, plus a recent-use boost (what the user picked or used in recent threads). No model call.
import { and, assistSuggestionUses, desc, eq, getDb, sql, threads } from '@edura/db';
import type { AssistSuggestionDTO, AssistSuggestionKind } from '@edura/shared';

export interface SuggestionCandidate {
  kind: AssistSuggestionKind;
  id: string;
  title: string;
  subtitle?: string | null;
  /** Extra words that should match (descriptions, synonyms, column titles…). */
  keywords?: string;
  handle?: string;
  href?: string;
}

const STOP = new Set(('a an and are as at be by can could do does for from had has have how i if in into is it its me my of on or our please '
  + 'should so than that the their them then there these they this to us was we were what when where which who why will with would you your '
  + 'review draft write find check tell give make about all any some summarise summarize list show').split(' '));

/** Lower-case word stems (very light stemming: plural "s" and "-ing"/"-ed" dropped). */
export function suggestionTerms(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    out.add(raw.replace(/(ing|ed|es|s)$/u, '') || raw);
  }
  return [...out];
}

/** Source synonyms so "case law" suggests CourtListener, "10-K" EDGAR and so on. */
export const SOURCE_KEYWORDS: Record<string, string> = {
  courtlistener: 'case law cases court courts judgment judgments opinion opinions precedent us federal appeal circuit',
  edgar: 'sec filing filings 10-k 10k 8-k 10-q annual report public company securities disclosure',
  web: 'web internet news online google article articles current latest',
  eurlex: 'eu european union directive regulation gdpr cjeu eur-lex',
  ecfr: 'cfr federal regulations regulation agency rule rules',
  uk_legislation: 'uk united kingdom act acts statute statutes legislation england wales scotland',
};

export interface RecentUse { kind: AssistSuggestionKind; id: string; uses: number; lastUsedAt: Date }

/** Score candidates; returns the best `limit` with a positive score (match or recent use), excluding `exclude` ids. */
export function rankSuggestions(prompt: string, candidates: SuggestionCandidate[], recent: RecentUse[], opts: { limit?: number; exclude?: string[]; now?: Date } = {}): AssistSuggestionDTO[] {
  const terms = suggestionTerms(prompt);
  const exclude = new Set(opts.exclude ?? []);
  const now = (opts.now ?? new Date()).getTime();
  const recentMap = new Map(recent.map((r) => [`${r.kind}:${r.id}`, r]));
  const scored: AssistSuggestionDTO[] = [];
  for (const c of candidates) {
    if (exclude.has(c.id) || exclude.has(`${c.kind}:${c.id}`)) continue;
    const titleTerms = new Set(suggestionTerms(c.title));
    const kwTerms = new Set(suggestionTerms(`${c.subtitle ?? ''} ${c.keywords ?? ''} ${c.handle ?? ''}`));
    let match = 0;
    for (const t of terms) {
      if (titleTerms.has(t)) match += 3;
      else if ([...titleTerms].some((x) => x.length >= 4 && t.length >= 4 && (x.startsWith(t) || t.startsWith(x)))) match += 2;
      else if (kwTerms.has(t)) match += 1;
    }
    const r = recentMap.get(`${c.kind}:${c.id}`);
    // Recent use alone suggests at most weakly; it mostly breaks ties between matches.
    const days = r ? Math.max(0, (now - r.lastUsedAt.getTime()) / 86_400_000) : Infinity;
    const recency = r ? Math.min(2, Math.log2(1 + r.uses)) * Math.exp(-days / 14) : 0;
    const score = match + recency;
    if (match === 0 && recency < 0.75) continue;
    scored.push({
      kind: c.kind, id: c.id, title: c.title, subtitle: c.subtitle ?? null, ...(c.handle ? { handle: c.handle } : {}), ...(c.href ? { href: c.href } : {}),
      score: Math.round(score * 100) / 100, reason: match && recency ? 'match+recent' : match ? 'match' : 'recent',
    });
  }
  return scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, opts.limit ?? 6);
}

/** Recent use: picked suggestions plus the context of the user's recent threads (projects, grids, sources). */
export async function loadRecentUse(workspaceId: string, userId: string): Promise<RecentUse[]> {
  const db = getDb();
  const [picked, recentThreads] = await Promise.all([
    db.select().from(assistSuggestionUses).where(and(eq(assistSuggestionUses.workspaceId, workspaceId), eq(assistSuggestionUses.userId, userId)))
      .orderBy(desc(assistSuggestionUses.lastUsedAt)).limit(200),
    db.select({ context: threads.context, updatedAt: threads.updatedAt }).from(threads)
      .where(and(eq(threads.workspaceId, workspaceId), eq(threads.ownerId, userId))).orderBy(desc(threads.updatedAt)).limit(30),
  ]);
  const map = new Map<string, RecentUse>();
  const add = (kind: AssistSuggestionKind, id: string, uses: number, at: Date) => {
    const k = `${kind}:${id}`;
    const cur = map.get(k);
    if (cur) { cur.uses += uses; if (at > cur.lastUsedAt) cur.lastUsedAt = at; } else map.set(k, { kind, id, uses, lastUsedAt: at });
  };
  for (const p of picked) add(p.kind as AssistSuggestionKind, p.refId, p.uses, p.lastUsedAt);
  for (const t of recentThreads) {
    const ctx = (t.context ?? {}) as { sources?: string[]; projectIds?: string[]; gridIds?: string[] };
    for (const s of ctx.sources ?? []) add('source', s, 1, t.updatedAt);
    for (const p of ctx.projectIds ?? []) add('project', p, 1, t.updatedAt);
    for (const g of ctx.gridIds ?? []) add('grid', g, 1, t.updatedAt);
  }
  return [...map.values()];
}

export async function recordSuggestionUse(workspaceId: string, userId: string, kind: AssistSuggestionKind, refId: string): Promise<void> {
  await getDb().insert(assistSuggestionUses).values({ workspaceId, userId, kind, refId })
    .onConflictDoUpdate({
      target: [assistSuggestionUses.workspaceId, assistSuggestionUses.userId, assistSuggestionUses.kind, assistSuggestionUses.refId],
      set: { uses: sql`${assistSuggestionUses.uses} + 1`, lastUsedAt: new Date() },
    });
}
