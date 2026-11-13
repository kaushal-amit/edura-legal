/**
 * Chronology orchestrators (run in the worker for QUEUES.chronology jobs; tests call them directly):
 * extraction of pending sources into proposed facts, then analysis (entities, issues, inconsistencies).
 * Sources are claimed atomically (pending → extracting), so two workers never extract the same file.
 */
import {
  and, asc, chronologies, chronologyIssues, chronologySources, chunks, entities, eq, factEntities, factIssues, facts, files,
  getDb, inArray, inconsistencies, sql,
} from '@edura/db';
import { getFileText } from '@edura/retrieval';
import { emitDomainEvent, redisConnection, tryLock } from '@edura/queue';
import type {
  ChronologyDatePrecision, ChronologyDraftKind, ChronologyEntityKind, ChronologyStatusValue, ChronologyStreamEvent, Citation,
} from '@edura/shared';
import { chronologyDateIso } from '@edura/shared';
import { lexicalVerdict } from '../citations.js';
import { syncMatterFacts } from './matter-facts.js'; // Phase 8 - H
import { loadSettings } from '../context.js';
import {
  detectChronologyInconsistencies, resolveChronologyEntities, suggestChronologyIssues,
  type EntityNameInput, type PromptFact,
} from './analyze.js';
import { generateChronologyDraft, type ChronologyDraftResult, type DraftFactInput } from './drafts.js';
import { extractChronologyFacts, type ExtractedChronologyFact } from './extract.js';
import { inconsistencyKey, isDuplicateChronologyFact, mergeChronologyDuplicates, unionBy } from './merge.js';
import {
  chronologyWindows, chunkForSpan, descriptionSimilarity, normalizeEntityName, pageForOffset, validateChronologyQuote,
  type ChunkSpan,
} from './text.js';
import { chronologyPerspective } from '../party-p14.js'; // Phase 14 — P1

/** At most this many LLM calls in parallel per job. */
export const CHRONOLOGY_LLM_CONCURRENCY = 4;
const WINDOW_CHARS = 30_000;
const WINDOW_OVERLAP = 1_500;
const FACT_WINDOW = 80;
const FACT_WINDOW_STEP = 70;
const MAX_ENTITY_NAMES_PER_CALL = 250;
const MAX_ISSUE_FACTS = 300;

type Emit = (e: ChronologyStreamEvent) => void | Promise<void>;
type FactRow = typeof facts.$inferSelect;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function mapLimit<T>(items: T[], limit: number, fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i]!, i); }
  }));
}

interface FactMeta {
  people?: string[];
  organizations?: string[];
  issues?: string[];
  entitiesLinked?: boolean;
  issuesLinked?: boolean;
  [k: string]: unknown;
}
const metaOf = (f: { metadata: Record<string, unknown> | null }): FactMeta => (f.metadata ?? {}) as FactMeta;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

// ───────────────────────── Status / version ─────────────────────────

export async function setChronologyStatus(chronologyId: string, status: ChronologyStatusValue, opts: { error?: string | null; emit?: Emit; meta?: Record<string, unknown> } = {}): Promise<void> {
  const db = getDb();
  await db.update(chronologies).set({
    status, error: opts.error ?? null, updatedAt: new Date(),
    ...(opts.meta ? { metadata: sql`${chronologies.metadata} || ${JSON.stringify(opts.meta)}::jsonb` } : {}),
  }).where(eq(chronologies.id, chronologyId));
  await opts.emit?.({ type: 'chronology.status', chronologyId, status, error: opts.error ?? null });
}

/** Bumps `metadata.factsVersion` (drafts generated at an older version are outdated). Returns the new version. */
export async function bumpChronologyFactsVersion(chronologyId: string): Promise<number> {
  const [row] = await getDb().update(chronologies).set({
    metadata: sql`jsonb_set(${chronologies.metadata}, '{factsVersion}', to_jsonb(coalesce((${chronologies.metadata}->>'factsVersion')::int, 0) + 1))`,
    updatedAt: new Date(),
  }).where(eq(chronologies.id, chronologyId)).returning({ metadata: chronologies.metadata });
  return Number((row?.metadata as Record<string, unknown> | undefined)?.factsVersion ?? 0);
}

// ───────────────────────── Source passages ─────────────────────────

async function fileChunks(fileId: string): Promise<ChunkSpan[]> {
  return getDb().select({ id: chunks.id, charStart: chunks.charStart, charEnd: chunks.charEnd, page: chunks.page, section: chunks.section })
    .from(chunks).where(eq(chunks.fileId, fileId)).orderBy(asc(chunks.ordinal));
}

function citationFor(a: {
  fileId: string; fileName: string; chunks: ChunkSpan[]; pages: { page: number; charStart: number; charEnd: number }[];
  quote: { quote: string; start: number; end: number }; claim: string; index?: number;
}): Citation | null {
  const chunk = chunkForSpan(a.chunks, a.quote.start, a.quote.end);
  if (!chunk) return null;
  return {
    index: a.index ?? 1,
    target: { kind: 'file', fileId: a.fileId, fileName: a.fileName, chunkId: chunk.id, page: chunk.page ?? pageForOffset(a.pages, a.quote.start) },
    quote: a.quote.quote,
    verification: lexicalVerdict(a.claim, a.quote.quote),
  };
}

/**
 * The citation for a passage the user typed for a manual fact: the quote must be found in the file text
 * (whitespace and quote marks are tolerated; the stored quote is the verbatim span). Null when not found.
 */
export async function chronologyCitationForQuote(fileId: string, quote: string, claim: string): Promise<Citation | null> {
  const [file] = await getDb().select({ name: files.name }).from(files).where(eq(files.id, fileId));
  const ft = await getFileText(fileId);
  if (!file || !ft?.text) return null;
  const q = validateChronologyQuote(ft.text, quote);
  if (!q) return null;
  return citationFor({ fileId, fileName: file.name, chunks: await fileChunks(fileId), pages: ft.pages ?? [], quote: q, claim });
}

/** Chunk texts by id (for drafting: the model and the verifier see the full passage). */
export async function chronologyPassages(chunkIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(chunkIds)];
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await getDb().select({ id: chunks.id, text: chunks.text }).from(chunks).where(inArray(chunks.id, ids.slice(i, i + 500)));
    for (const r of rows) out.set(r.id, r.text);
  }
  return out;
}

const citationKey = (c: Citation) => (c.target.kind === 'file' ? `${c.target.fileId}|${c.quote.replace(/\s+/g, ' ').trim()}` : `${c.target.snippetId}|${c.quote}`);
const reindex = (cs: Citation[]) => cs.map((c, i) => ({ ...c, index: i + 1 }));

// ───────────────────────── Extraction ─────────────────────────

/** Polls until the file is ingested. Throws if ingestion failed or timed out. */
async function waitForFile(fileId: string, timeoutMs: number, intervalMs = 2000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const [f] = await getDb().select({ status: files.status, error: files.error }).from(files).where(eq(files.id, fileId));
    if (!f) throw new Error('The file no longer exists');
    if (f.status === 'ready') return;
    if (f.status === 'failed') throw new Error(`The file could not be processed${f.error ? `: ${f.error}` : ''}`);
    if (Date.now() - t0 > timeoutMs) throw new Error('Timed out waiting for the file to be processed');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

interface Candidate extends ExtractedChronologyFact { citations: Citation[]; quotes: string[] }

export interface ChronologyExtractionOutcome {
  processed: number;
  failed: number;
  created: number;
  merged: number;
  /** True when this run finished the last extracting source: the caller should run / enqueue analysis. */
  analyze: boolean;
}

/** Extract every pending source (or just `fileIds`) of the chronology into proposed facts. */
export async function runChronologyExtraction(chronologyId: string, opts: {
  fileIds?: string[]; emit?: Emit; waitTimeoutMs?: number; signal?: AbortSignal;
} = {}): Promise<ChronologyExtractionOutcome> {
  const db = getDb();
  const emit = opts.emit;
  const [chron] = await db.select().from(chronologies).where(eq(chronologies.id, chronologyId));
  if (!chron) throw new Error('Chronology not found');
  chron.perspective = await chronologyPerspective(chron); // Phase 14 — P1: the matter's party by default
  const pending = await db.select({ fileId: chronologySources.fileId }).from(chronologySources).where(and(
    eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.status, 'pending'),
    ...(opts.fileIds?.length ? [inArray(chronologySources.fileId, opts.fileIds)] : []),
  ));
  const outcome: ChronologyExtractionOutcome = { processed: 0, failed: 0, created: 0, merged: 0, analyze: false };
  if (!pending.length) return outcome;
  await setChronologyStatus(chronologyId, 'extracting', { emit });
  const settings = await loadSettings(chron.workspaceId);
  const ctx = { workspaceId: chron.workspaceId, userId: chron.ownerId, allowed: settings.allowedModelTiers, signal: opts.signal };
  const total = (await db.select({ id: chronologySources.fileId }).from(chronologySources).where(eq(chronologySources.chronologyId, chronologyId))).length;
  let firstError: string | null = null;

  for (const { fileId } of pending) {
    if (opts.signal?.aborted) break;
    const [claimed] = await db.update(chronologySources).set({ status: 'extracting', error: null })
      .where(and(eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.fileId, fileId), eq(chronologySources.status, 'pending')))
      .returning();
    if (!claimed) continue; // another worker has it
    const progress = async (status: 'extracting' | 'done' | 'failed', factCount: number, error?: string) => {
      const done = (await db.select({ id: chronologySources.fileId }).from(chronologySources).where(and(
        eq(chronologySources.chronologyId, chronologyId), inArray(chronologySources.status, ['done', 'failed']),
      ))).length;
      await emit?.({ type: 'chronology.progress', chronologyId, fileId, status, factCount, done, total, error: error ?? null });
    };
    await progress('extracting', 0);
    try {
      await waitForFile(fileId, opts.waitTimeoutMs ?? 10 * 60_000);
      const [file] = await db.select({ name: files.name }).from(files).where(eq(files.id, fileId));
      const ft = await getFileText(fileId);
      if (!ft?.text.trim()) throw new Error('No text could be extracted from this file');
      const fileName = file?.name ?? 'Document';
      const chunkRows = await fileChunks(fileId);
      const windows = chronologyWindows(ft.text, WINDOW_CHARS, WINDOW_OVERLAP);
      const found: ExtractedChronologyFact[][] = new Array(windows.length);
      let windowErrors = 0; let lastWindowError = '';
      await mapLimit(windows, CHRONOLOGY_LLM_CONCURRENCY, async (w, i) => {
        if (opts.signal?.aborted) return;
        try {
          found[i] = (await extractChronologyFacts({
            ...ctx, fileName, fullText: ft.text, window: w, perspective: chron.perspective, chronologyName: chron.name,
          })).facts;
        } catch (e) {
          windowErrors++; lastWindowError = errMsg(e); found[i] = [];
        }
      });
      if (windows.length && windowErrors === windows.length) throw new Error(lastWindowError || 'Extraction failed');

      // Within the file: sort by position, merge duplicates (window overlaps produce exact repeats).
      const candidates: Candidate[] = found.flat().sort((x, y) => x.quote.start - y.quote.start).map((f) => {
        const c = citationFor({ fileId, fileName, chunks: chunkRows, pages: ft.pages ?? [], quote: f.quote, claim: f.description });
        return { ...f, citations: c ? [c] : [], quotes: [f.quote.quote] };
      });
      const unique = mergeChronologyDuplicates(candidates, (kept, dup): Candidate => ({
        ...kept,
        significance: kept.significance === 'key' || dup.significance === 'key' ? 'key' as const : kept.significance,
        people: unionBy(kept.people, dup.people, normalizeEntityName),
        organizations: unionBy(kept.organizations, dup.organizations, normalizeEntityName),
        issues: unionBy(kept.issues, dup.issues, (s) => s.toLowerCase()),
        citations: unionBy(kept.citations, dup.citations, citationKey),
        quotes: unionBy(kept.quotes, dup.quotes, (s) => s),
      }));

      // Against the facts already in the chronology (other sources): union citations into the existing fact.
      const existing = await db.select().from(facts).where(eq(facts.chronologyId, chronologyId));
      const existingM = existing.map((f) => {
        const m = metaOf(f);
        return {
          row: f, iso: chronologyDateIso(f.dateStart, f.datePrecision), description: f.description,
          people: strings(m.people), organizations: strings(m.organizations), quotes: (f.citations ?? []).map((c) => c.quote),
        };
      });
      let created = 0; let merged = 0;
      const inserts: (typeof facts.$inferInsert)[] = [];
      for (const f of unique) {
        const dup = existingM.find((e) => isDuplicateChronologyFact(e, f));
        if (dup) {
          const m = metaOf(dup.row);
          const citations = reindex(unionBy(dup.row.citations ?? [], f.citations, citationKey));
          const people = unionBy(strings(m.people), f.people, normalizeEntityName);
          const organizations = unionBy(strings(m.organizations), f.organizations, normalizeEntityName);
          const addedNames = people.length + organizations.length > strings(m.people).length + strings(m.organizations).length;
          await db.update(facts).set({
            citations,
            metadata: {
              ...m, people, organizations, issues: unionBy(strings(m.issues), f.issues, (s) => s.toLowerCase()),
              sourceFileIds: [...new Set([...strings(m.sourceFileIds), fileId])],
              ...(addedNames ? { entitiesLinked: false } : {}),
            },
            updatedAt: new Date(),
          }).where(eq(facts.id, dup.row.id));
          dup.quotes.push(...f.quotes);
          merged++;
          continue;
        }
        inserts.push({
          chronologyId, dateStart: f.dateStart, datePrecision: f.precision, dateText: f.dateText, description: f.description,
          significance: f.significance, status: 'proposed', origin: 'ai', sourceFileId: fileId, citations: reindex(f.citations),
          metadata: {
            people: f.people, organizations: f.organizations, issues: f.issues, quoteStart: f.quote.start, sourceFileIds: [fileId],
            entitiesLinked: false, issuesLinked: false,
          },
        });
        created++;
      }
      for (let i = 0; i < inserts.length; i += 200) await db.insert(facts).values(inserts.slice(i, i + 200));
      await db.update(chronologySources).set({
        status: 'done', factCount: created + merged, processedAt: new Date(),
        error: windowErrors ? `${windowErrors} of ${windows.length} parts could not be read: ${lastWindowError}`.slice(0, 1000) : null,
        metadata: { ...(claimed.metadata ?? {}), windows: windows.length, created, merged },
      }).where(and(eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.fileId, fileId)));
      outcome.processed++; outcome.created += created; outcome.merged += merged;
      if (created || merged) {
        await bumpChronologyFactsVersion(chronologyId);
        await emit?.({ type: 'chronology.fact', chronologyId, count: created + merged });
      }
      await progress('done', created + merged);
    } catch (e) {
      const msg = errMsg(e).slice(0, 1000);
      firstError ??= msg;
      outcome.failed++;
      await db.update(chronologySources).set({ status: 'failed', error: msg, processedAt: new Date() })
        .where(and(eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.fileId, fileId)));
      await progress('failed', 0, msg);
    }
  }

  // Another worker still extracting: it finishes the job (and triggers analysis).
  const still = await db.select({ id: chronologySources.fileId }).from(chronologySources)
    .where(and(eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.status, 'extracting'))).limit(1);
  if (still.length) return outcome;
  const meta = { lastExtractedAt: new Date().toISOString() };
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(facts).where(eq(facts.chronologyId, chronologyId));
  if (!Number(n) && outcome.failed && !outcome.processed) {
    await setChronologyStatus(chronologyId, 'failed', { error: firstError, emit, meta });
    return outcome;
  }
  await setChronologyStatus(chronologyId, 'analyzing', { emit, meta, error: outcome.failed ? `${outcome.failed} source(s) failed: ${firstError}`.slice(0, 1000) : null });
  outcome.analyze = true;
  return outcome;
}

// ───────────────────────── Analysis ─────────────────────────

export interface ChronologyAnalysisOutcome { skipped: boolean; entities: number; issues: number; inconsistencies: number; linked: number }

async function releaseLock(key: string) {
  try { await redisConnection().del(`edura:lock:${key}`); } catch { /* ignore */ }
}

/** Entity resolution, fact-entity links, issue suggestion and the inconsistency check. */
export async function runChronologyAnalysis(chronologyId: string, opts: { emit?: Emit; signal?: AbortSignal } = {}): Promise<ChronologyAnalysisOutcome> {
  const lockKey = `chronology-analyze:${chronologyId}`;
  let locked = true;
  try { locked = await tryLock(lockKey, 15 * 60); } catch { locked = true; /* redis unavailable: proceed */ }
  if (!locked) return { skipped: true, entities: 0, issues: 0, inconsistencies: 0, linked: 0 };
  const emit = opts.emit;
  try {
    return await analyze(chronologyId, opts.signal, emit);
  } catch (e) {
    await setChronologyStatus(chronologyId, 'failed', { error: errMsg(e).slice(0, 2000), emit }).catch(() => undefined);
    throw e;
  } finally {
    await releaseLock(lockKey);
  }
}

async function analyze(chronologyId: string, signal: AbortSignal | undefined, emit: Emit | undefined): Promise<ChronologyAnalysisOutcome> {
  const db = getDb();
  const [chron] = await db.select().from(chronologies).where(eq(chronologies.id, chronologyId));
  if (!chron) throw new Error('Chronology not found');
  chron.perspective = await chronologyPerspective(chron); // Phase 14 — P1: the matter's party by default
  await setChronologyStatus(chronologyId, 'analyzing', { emit, error: chron.error });
  const settings = await loadSettings(chron.workspaceId);
  const ctx = { workspaceId: chron.workspaceId, userId: chron.ownerId, allowed: settings.allowedModelTiers, signal };
  const rows = await db.select().from(facts).where(eq(facts.chronologyId, chronologyId))
    .orderBy(sql`${facts.dateStart} asc nulls last`, asc(facts.createdAt));
  const live = rows.filter((f) => f.status !== 'rejected');
  let linked = 0;

  // 1. Entities.
  const existing = await db.select().from(entities).where(eq(entities.chronologyId, chronologyId));
  const byKey = new Map<string, string>();
  for (const e of existing) for (const n of [e.name, ...(e.aliases ?? [])]) { const k = normalizeEntityName(n); if (k) byKey.set(k, e.id); }
  const toLink = live.filter((f) => !metaOf(f).entitiesLinked);
  const fresh = new Map<string, EntityNameInput>();
  for (const f of toLink) {
    const m = metaOf(f);
    for (const [list, kind] of [[strings(m.people), 'person'], [strings(m.organizations), 'organization']] as [string[], ChronologyEntityKind][]) {
      for (const name of list) {
        const k = normalizeEntityName(name);
        if (k && !byKey.has(k) && !fresh.has(k)) fresh.set(k, { name, kind, sample: f.description.replace(/^\(mock\)\s*/, '') });
      }
    }
  }
  const names = [...fresh.values()];
  let createdEntities = 0;
  for (let i = 0; i < names.length; i += MAX_ENTITY_NAMES_PER_CALL) {
    const batch = names.slice(i, i + MAX_ENTITY_NAMES_PER_CALL);
    const current = await db.select().from(entities).where(eq(entities.chronologyId, chronologyId));
    const clusters = await resolveChronologyEntities({
      ...ctx, names: batch, existing: current.map((e) => ({ name: e.name, kind: e.kind, aliases: e.aliases ?? [] })),
    });
    for (const c of clusters) {
      const members = c.names.map((n) => batch[n - 1]!.name);
      let id: string;
      if (c.existing) {
        const e = current[c.existing - 1]!;
        id = e.id;
        const aliases = unionBy(e.aliases ?? [], members.filter((m) => normalizeEntityName(m) !== normalizeEntityName(e.name)), normalizeEntityName);
        if (aliases.length !== (e.aliases ?? []).length) await db.update(entities).set({ aliases }).where(eq(entities.id, e.id));
      } else {
        const [row] = await db.insert(entities).values({
          chronologyId, name: c.name, kind: c.kind, description: c.description,
          aliases: unionBy([], members.filter((m) => normalizeEntityName(m) !== normalizeEntityName(c.name)), normalizeEntityName),
          metadata: { origin: 'ai' },
        }).returning({ id: entities.id });
        id = row!.id;
        createdEntities++;
      }
      for (const m of [c.name, ...members]) { const k = normalizeEntityName(m); if (k) byKey.set(k, id); }
    }
  }
  for (const f of toLink) {
    const m = metaOf(f);
    const ids = [...new Set([...strings(m.people), ...strings(m.organizations)].map((n) => byKey.get(normalizeEntityName(n))).filter((x): x is string => !!x))];
    if (ids.length) {
      const res = await db.insert(factEntities).values(ids.map((entityId) => ({ factId: f.id, entityId }))).onConflictDoNothing().returning();
      linked += res.length;
    }
    await db.update(facts).set({ metadata: { ...m, entitiesLinked: true } }).where(eq(facts.id, f.id));
    f.metadata = { ...m, entitiesLinked: true };
  }

  // Entity names per fact (canonical names from the links).
  const links = live.length ? await db.select({ factId: factEntities.factId, name: entities.name }).from(factEntities)
    .innerJoin(entities, eq(entities.id, factEntities.entityId)).where(inArray(factEntities.factId, live.map((f) => f.id))) : [];
  const namesByFact = new Map<string, string[]>();
  for (const l of links) namesByFact.set(l.factId, [...(namesByFact.get(l.factId) ?? []), l.name]);
  const srcIds = [...new Set(live.map((f) => f.sourceFileId).filter((x): x is string => !!x))];
  const fileNames = new Map((srcIds.length ? await db.select({ id: files.id, name: files.name }).from(files).where(inArray(files.id, srcIds)) : [])
    .map((r) => [r.id, r.name] as const));
  const promptFacts: PromptFact[] = live.map((f, i) => ({
    n: i + 1, iso: chronologyDateIso(f.dateStart, f.datePrecision), dateText: f.dateText, description: f.description.replace(/^\(mock\)\s*/, ''),
    status: f.status, significance: f.significance, entities: namesByFact.get(f.id) ?? [], issues: strings(metaOf(f).issues),
    source: f.sourceFileId ? fileNames.get(f.sourceFileId) ?? '' : '', quote: f.citations?.[0]?.quote ?? '',
  }));
  const idOf = (n: number) => live[n - 1]?.id;

  // 2. Issues.
  const existingIssues = await db.select().from(chronologyIssues).where(eq(chronologyIssues.chronologyId, chronologyId));
  let createdIssues = 0;
  const unlinkedIssues = live.filter((f) => !metaOf(f).issuesLinked);
  if (!existingIssues.length && live.length) {
    const suggested = await suggestChronologyIssues({ ...ctx, facts: promptFacts.slice(0, MAX_ISSUE_FACTS), perspective: chron.perspective, chronologyName: chron.name });
    for (const s of suggested) {
      const [row] = await db.insert(chronologyIssues).values({ chronologyId, name: s.name, description: s.description, metadata: { origin: 'ai' } }).returning({ id: chronologyIssues.id });
      createdIssues++;
      const ids = s.facts.map(idOf).filter((x): x is string => !!x);
      if (ids.length) {
        const res = await db.insert(factIssues).values(ids.map((factId) => ({ factId, issueId: row!.id }))).onConflictDoNothing().returning();
        linked += res.length;
      }
    }
  } else if (existingIssues.length) {
    for (const f of unlinkedIssues) {
      const labels = strings(metaOf(f).issues);
      const ids = existingIssues.filter((iss) => labels.some((l) => descriptionSimilarity(l, iss.name) >= 0.6)).map((iss) => iss.id);
      if (ids.length) {
        const res = await db.insert(factIssues).values(ids.map((issueId) => ({ factId: f.id, issueId }))).onConflictDoNothing().returning();
        linked += res.length;
      }
    }
  }
  if (unlinkedIssues.length) {
    await db.update(facts).set({ metadata: sql`${facts.metadata} || '{"issuesLinked": true}'::jsonb` })
      .where(inArray(facts.id, unlinkedIssues.map((f) => f.id)));
  }

  // 3. Inconsistencies, over date-sorted windows of facts.
  const windows: PromptFact[][] = [];
  for (let i = 0; i < promptFacts.length; i += FACT_WINDOW_STEP) {
    windows.push(promptFacts.slice(i, i + FACT_WINDOW));
    if (i + FACT_WINDOW >= promptFacts.length) break;
  }
  const found: Awaited<ReturnType<typeof detectChronologyInconsistencies>>[] = [];
  await mapLimit(windows, CHRONOLOGY_LLM_CONCURRENCY, async (w, i) => {
    found[i] = await detectChronologyInconsistencies({ ...ctx, facts: w, perspective: chron.perspective, chronologyName: chron.name });
  });
  const known = new Set((await db.select({ factIds: inconsistencies.factIds }).from(inconsistencies)
    .where(eq(inconsistencies.chronologyId, chronologyId))).map((r) => inconsistencyKey(r.factIds ?? [])));
  let createdInc = 0;
  for (const inc of found.flat()) {
    const ids = [...new Set(inc.facts.map(idOf).filter((x): x is string => !!x))];
    if (!ids.length) continue;
    const key = inconsistencyKey(ids);
    if (known.has(key)) continue;
    known.add(key);
    await db.insert(inconsistencies).values({
      chronologyId, kind: inc.kind, factIds: ids, explanation: inc.explanation, status: 'open', metadata: { origin: inc.origin },
    });
    createdInc++;
  }

  if (linked) await bumpChronologyFactsVersion(chronologyId);
  if (chron.matterId) await syncMatterFacts(chron.matterId).catch(() => undefined); // Phase 8 - H: accumulate into the matter fact record
  // A newer extraction may have started meanwhile: it re-runs the analysis when it finishes.
  const extracting = await db.select({ id: chronologySources.fileId }).from(chronologySources)
    .where(and(eq(chronologySources.chronologyId, chronologyId), eq(chronologySources.status, 'extracting'))).limit(1);
  await setChronologyStatus(chronologyId, extracting.length ? 'extracting' : 'ready', {
    emit, meta: { lastAnalyzedAt: new Date().toISOString() }, error: chron.error,
  });
  if (!extracting.length) {
    await emitDomainEvent(chron.workspaceId, 'chronology.ready', { type: 'chronology', id: chronologyId }, {
      name: chron.name, entities: createdEntities, issues: createdIssues, inconsistencies: createdInc,
    });
  }
  await emit?.({ type: 'chronology.analysis', chronologyId, entities: createdEntities, issues: createdIssues, inconsistencies: createdInc });
  return { skipped: false, entities: createdEntities, issues: createdIssues, inconsistencies: createdInc, linked };
}

// ───────────────────────── Drafts ─────────────────────────

/** Loads the facts for a draft (filtered by entity / issue), their passages, and drafts from them. */
export async function draftChronology(chronologyId: string, a: {
  kind: ChronologyDraftKind; entityId?: string | null; issueId?: string | null; instructions?: string; userId: string; signal?: AbortSignal;
}): Promise<ChronologyDraftResult & { factsVersion: number; factIds: string[] }> {
  const db = getDb();
  const [chron] = await db.select().from(chronologies).where(eq(chronologies.id, chronologyId));
  if (!chron) throw new Error('Chronology not found');
  chron.perspective = await chronologyPerspective(chron); // Phase 14 — P1: the matter's party by default
  const factsVersion = Number((chron.metadata as Record<string, unknown>)?.factsVersion ?? 0);
  const rows = (await db.select().from(facts).where(eq(facts.chronologyId, chronologyId))
    .orderBy(sql`${facts.dateStart} asc nulls last`, asc(facts.createdAt))).filter((f) => f.status !== 'rejected');
  const ids = rows.map((f) => f.id);
  const entLinks = ids.length ? await db.select({ factId: factEntities.factId, entityId: factEntities.entityId, name: entities.name })
    .from(factEntities).innerJoin(entities, eq(entities.id, factEntities.entityId)).where(inArray(factEntities.factId, ids)) : [];
  const issLinks = ids.length ? await db.select({ factId: factIssues.factId, issueId: factIssues.issueId, name: chronologyIssues.name })
    .from(factIssues).innerJoin(chronologyIssues, eq(chronologyIssues.id, factIssues.issueId)).where(inArray(factIssues.factId, ids)) : [];
  let selected = rows;
  let entityName: string | null = null; let issueName: string | null = null;
  if (a.entityId) {
    const [e] = await db.select().from(entities).where(and(eq(entities.id, a.entityId), eq(entities.chronologyId, chronologyId)));
    if (!e) throw new Error('Entity not found');
    entityName = e.name;
    const set = new Set(entLinks.filter((l) => l.entityId === e.id).map((l) => l.factId));
    selected = rows.filter((f) => set.has(f.id));
  }
  if (a.issueId) {
    const [iss] = await db.select().from(chronologyIssues).where(and(eq(chronologyIssues.id, a.issueId), eq(chronologyIssues.chronologyId, chronologyId)));
    if (!iss) throw new Error('Issue not found');
    issueName = iss.name;
    const set = new Set(issLinks.filter((l) => l.issueId === iss.id).map((l) => l.factId));
    selected = selected.filter((f) => set.has(f.id));
  }
  const input: DraftFactInput[] = selected.map((f) => ({
    id: f.id, iso: chronologyDateIso(f.dateStart, f.datePrecision), precision: f.datePrecision as ChronologyDatePrecision,
    dateText: f.dateText, description: f.description, significance: f.significance, status: f.status,
    entities: entLinks.filter((l) => l.factId === f.id).map((l) => l.name),
    issues: issLinks.filter((l) => l.factId === f.id).map((l) => l.name),
    citations: f.citations ?? [],
  }));
  const passages = await chronologyPassages(input.flatMap((f) => f.citations.flatMap((c) => (c.target.kind === 'file' ? [c.target.chunkId] : []))));
  const settings = await loadSettings(chron.workspaceId);
  const out = await generateChronologyDraft({
    workspaceId: chron.workspaceId, userId: a.userId, allowed: settings.allowedModelTiers, signal: a.signal,
    kind: a.kind, chronologyName: chron.name, perspective: chron.perspective, instructions: a.instructions,
    entityName, issueName, facts: input, passages,
  });
  return { ...out, factsVersion, factIds: selected.map((f) => f.id) }; // Phase 8 - H: factIds
}

export type { FactRow as ChronologyFactRow };
