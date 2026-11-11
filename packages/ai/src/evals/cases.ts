import { eq, getDb, messages, projects, threads } from '@edura/db';
import { deleteFile, getFileText, ingestFile, saveUpload } from '@edura/retrieval';
import type { Citation, EvalFeatureValue, GridColumnType, ModelTier, SendMessageInput, StreamEvent } from '@edura/shared';
import { analyzeContractRule, type ContractRuleResult } from '../contracts/analyze.js';
import type { ContractRuleLike } from '../contracts/heuristics.js';
import { extractChronologyFacts } from '../chronology/extract.js';
import { chronologyWindows } from '../chronology/text.js';
import { runAssistTurn } from '../assist/index.js';
import { analyzeCell } from '../grid.js';
import { stripMarkers } from '../citations.js';
import { containsFact, labelMatches, quoteIsExact, valuesMatch } from './normalize.js';
import type { CaseOutcome, EvalCaseDef, EvalFixture, MetricMap } from './types.js';

// The four feature runners. Each one calls the same entry point the product uses (runAssistTurn, analyzeCell,
// analyzeContractRule, extractChronologyFacts), then scores the output with deterministic checks against the
// stored text of each fixture (getFileText). Nothing here calls a judge; see judge.ts.

export interface CaseCtx {
  workspaceId: string;
  userId: string;
  projectId: string;
  allowed?: ModelTier[];
}

export interface SeededFile { id: string; name: string; text: string }
export type SeededFiles = Map<string, SeededFile>;

type GridCol = { title: string; prompt: string; type: string; options?: string[] };
type Rule = ContractRuleLike & { title: string };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const frac = (hit: number, total: number): number | null => (total > 0 ? hit / total : null);

/** Upload each fixture into the case project and ingest it, so retrieval sees the same text the product would. */
export async function seedFixtures(ctx: CaseCtx, fixtures: EvalFixture[]): Promise<SeededFiles> {
  const out: SeededFiles = new Map();
  for (const f of fixtures) {
    const row = await saveUpload({
      workspaceId: ctx.workspaceId, userId: ctx.userId, projectId: ctx.projectId,
      name: f.name, mimeType: 'text/plain', buffer: Buffer.from(f.text, 'utf8'),
    });
    await ingestFile(row.id);
    const stored = await getFileText(row.id);
    out.set(f.name, { id: row.id, name: f.name, text: stored?.text ?? f.text });
  }
  return out;
}

/** Remove the fixtures and the throwaway project. Errors are swallowed: cleanup must not fail the run. */
export async function cleanupFixtures(projectId: string, files: SeededFiles): Promise<void> {
  for (const f of files.values()) await deleteFile(f.id).catch(() => undefined);
  await getDb().delete(projects).where(eq(projects.id, projectId)).catch(() => undefined);
}

export async function runFeatureCase(ctx: CaseCtx, feature: EvalFeatureValue, def: EvalCaseDef, files: SeededFiles): Promise<CaseOutcome> {
  switch (feature) {
    case 'assist': return runAssistCase(ctx, def, files);
    case 'grid': return runGridCase(ctx, def, files);
    case 'contract_review': return runContractCase(ctx, def, files);
    case 'chronology': return runChronologyCase(ctx, def, files);
  }
}

function docFor(files: SeededFiles, name: unknown): SeededFile {
  const doc = files.get(String(name));
  if (!doc) throw new Error(`Fixture "${String(name)}" was not seeded`);
  return doc;
}

// ───────────────────────── Assist ─────────────────────────

async function runAssistCase(ctx: CaseCtx, def: EvalCaseDef, files: SeededFiles): Promise<CaseOutcome> {
  const db = getDb();
  const question = String(def.input.question ?? '');
  const [thread] = await db.insert(threads).values({ workspaceId: ctx.workspaceId, ownerId: ctx.userId, title: `[eval] ${question.slice(0, 80)}` })
    .returning({ id: threads.id });
  try {
    const [userMsg] = await db.insert(messages).values({ threadId: thread!.id, role: 'user', content: question }).returning({ id: messages.id });
    const events: StreamEvent[] = [];
    const input = {
      content: question,
      context: { sources: [], projectIds: [ctx.projectId], fileIds: [] },
      mode: 'answer',
    } as SendMessageInput;
    const { messageId } = await runAssistTurn({
      workspaceId: ctx.workspaceId, userId: ctx.userId, threadId: thread!.id, userMessageId: userMsg!.id,
      input, emit: (e) => { events.push(e); },
    });
    const [row] = await db.select({ content: messages.content, citations: messages.citations }).from(messages).where(eq(messages.id, messageId));
    const answer = stripMarkers(row?.content ?? '');
    const citations = (row?.citations ?? []) as Citation[];
    const errorEvent = events.find((e): e is Extract<StreamEvent, { type: 'error' }> => e.type === 'error');

    const byId = new Map([...files.values()].map((f) => [f.id, f]));
    const exact = citations.map((c) => {
      if (c.target.kind !== 'file') return false;
      const f = byId.get(c.target.fileId);
      return !!f && quoteIsExact(f.text, c.quote);
    });
    const exactCount = exact.filter(Boolean).length;

    const requiredFacts = strings(def.expected.requiredFacts);
    const hits = requiredFacts.filter((fact) => containsFact(answer, fact));
    const citeNames = strings(def.expected.citeFileNames);
    const citedNames = new Set(citations.map((c) => (c.target.kind === 'file' ? c.target.fileName : '')));
    const verified = citations.filter((c) => c.verification === 'verified').length;

    const metrics: MetricMap = {
      fact_recall: frac(hits.length, requiredFacts.length),
      source_recall: frac(citeNames.filter((n) => citedNames.has(n)).length, citeNames.length),
      exact_quote_rate: frac(exactCount, citations.length),
      verification_rate: frac(verified, citations.length),
    };
    const hardFailures: string[] = [];
    if (citations.length - exactCount > 0) hardFailures.push(`${citations.length - exactCount} citation quote(s) are not exact passages`);
    return {
      output: {
        answer,
        citations: citations.map((c, i) => ({
          fileName: c.target.kind === 'file' ? c.target.fileName : c.target.kind === 'source' ? c.target.title : '',
          quote: c.quote, verification: c.verification, exact: exact[i] ?? false,
        })),
        missingFacts: requiredFacts.filter((f) => !hits.includes(f)),
      },
      metrics,
      primaryMetric: 'fact_recall',
      judgeText: `Question: ${question}\n\nAnswer:\n${answer}\n\nCitations:\n${citations.map((c) => `- ${c.target.kind === 'file' ? c.target.fileName : 'source'}: "${c.quote}"`).join('\n') || '(none)'}`,
      error: errorEvent?.message ?? null,
      hardFailures,
    };
  } finally {
    await db.delete(threads).where(eq(threads.id, thread!.id)).catch(() => undefined);
  }
}

// ───────────────────────── Grid ─────────────────────────

async function runGridCase(ctx: CaseCtx, def: EvalCaseDef, files: SeededFiles): Promise<CaseOutcome> {
  const doc = docFor(files, def.input.document);
  const columns = (def.input.columns ?? []) as GridCol[];
  const expected = (def.expected.values ?? {}) as Record<string, string | null>;
  const values: Record<string, unknown> = {};
  const lines: string[] = [];
  let correct = 0;
  let quotes = 0;
  let exactQuotes = 0;
  for (const col of columns) {
    const res = await analyzeCell({
      workspaceId: ctx.workspaceId, userId: ctx.userId, fileId: doc.id, fileName: doc.name,
      column: { title: col.title, prompt: col.prompt, type: col.type as GridColumnType, options: col.options ?? null },
      allowed: ctx.allowed,
    });
    const exp = expected[col.title] ?? null;
    const ok = valuesMatch(col.type, res.value, exp);
    if (ok) correct++;
    for (const c of res.citations) {
      quotes++;
      if (c.target.kind === 'file' && quoteIsExact(doc.text, c.quote)) exactQuotes++;
    }
    values[col.title] = { value: res.value, expected: exp, correct: ok, verdict: res.verdict, rationale: res.rationale };
    lines.push(`${col.title}: ${res.value ?? '(no value)'} | expected ${exp ?? '(not stated)'} | ${res.rationale}`);
  }
  return {
    output: { values },
    metrics: { extraction_accuracy: frac(correct, columns.length), quote_exact_rate: frac(exactQuotes, quotes) },
    primaryMetric: 'extraction_accuracy',
    judgeText: `Document: ${doc.name}\n\n${lines.join('\n')}`,
    error: null,
    hardFailures: quotes > exactQuotes ? [`${quotes - exactQuotes} cell citation quote(s) are not exact passages`] : [],
  };
}

// ───────────────────────── Contract review ─────────────────────────

async function runContractCase(ctx: CaseCtx, def: EvalCaseDef, files: SeededFiles): Promise<CaseOutcome> {
  const doc = docFor(files, def.input.document);
  const rules = (def.input.rules ?? []) as Rule[];
  const labels = (def.expected.labels ?? {}) as Record<string, string>;
  const results: Record<string, unknown> = {};
  const lines: string[] = [];
  let correct = 0;
  let clauses = 0;
  let exactClauses = 0;
  let quotes = 0;
  let exactQuotes = 0;
  for (const rule of rules) {
    const r: ContractRuleResult = await analyzeContractRule({
      workspaceId: ctx.workspaceId, userId: ctx.userId, fileId: doc.id, fileName: doc.name, rule, fullText: doc.text, allowed: ctx.allowed,
    });
    const exp = labels[rule.title] ?? '';
    const ok = labelMatches(r.label, exp);
    if (ok) correct++;
    if (r.clauseText) {
      clauses++;
      if (doc.text.includes(r.clauseText)) exactClauses++;
    }
    for (const c of r.citations) {
      quotes++;
      if (quoteIsExact(doc.text, c.quote)) exactQuotes++;
    }
    results[rule.title] = { label: r.label, expected: exp, correct: ok, clauseText: r.clauseText, explanation: r.explanation };
    lines.push(`${rule.title}: ${r.label} | expected ${exp} | clause: ${r.clauseText ?? '(none)'} | ${r.explanation}`);
  }
  return {
    output: { results },
    metrics: {
      label_accuracy: frac(correct, rules.length),
      clause_exact_rate: frac(exactClauses, clauses),
      quote_exact_rate: frac(exactQuotes, quotes),
    },
    primaryMetric: 'label_accuracy',
    judgeText: `Contract: ${doc.name}\n\n${lines.join('\n')}`,
    error: null,
    hardFailures: [
      ...(clauses > exactClauses ? [`${clauses - exactClauses} clause quote(s) are not in the contract text`] : []),
      ...(quotes > exactQuotes ? [`${quotes - exactQuotes} citation quote(s) are not exact passages`] : []),
    ],
  };
}

// ───────────────────────── Chronology ─────────────────────────

async function runChronologyCase(ctx: CaseCtx, def: EvalCaseDef, files: SeededFiles): Promise<CaseOutcome> {
  const doc = docFor(files, def.input.document);
  const windows = chronologyWindows(doc.text);
  const facts: Awaited<ReturnType<typeof extractChronologyFacts>>['facts'] = [];
  for (const window of windows) {
    const out = await extractChronologyFacts({
      workspaceId: ctx.workspaceId, userId: ctx.userId, allowed: ctx.allowed, fileName: doc.name, fullText: doc.text,
      window, chronologyName: 'Quality evaluation',
    });
    facts.push(...out.facts);
  }
  const expected = (def.expected.facts ?? []) as { dateIso: string; keywords: string[] }[];
  const matched = expected.map((e) => facts.some((f) => f.iso === e.dateIso
    && e.keywords.every((k) => containsFact(`${f.description} ${f.quote.quote}`, k))));
  const expectedDates = new Set(expected.map((e) => e.dateIso));
  const exactFacts = facts.filter((f) => doc.text.includes(f.quote.quote)).length;
  return {
    output: {
      facts: facts.map((f) => ({ dateIso: f.iso, description: f.description, quote: f.quote.quote })),
      matched: expected.map((e, i) => ({ dateIso: e.dateIso, found: matched[i] })),
    },
    metrics: {
      fact_recall: frac(matched.filter(Boolean).length, expected.length),
      fact_precision: frac(facts.filter((f) => expectedDates.has(f.iso ?? '')).length, facts.length),
      quote_exact_rate: frac(exactFacts, facts.length),
    },
    primaryMetric: 'fact_recall',
    judgeText: `Document: ${doc.name}\n\n${facts.map((f) => `${f.iso ?? 'undated'}: ${f.description} | quote: "${f.quote.quote}"`).join('\n') || '(no facts)'}`,
    error: null,
    hardFailures: exactFacts < facts.length ? [`${facts.length - exactFacts} fact quote(s) are not in the document text`] : [],
  };
}

/**
 * The judge's signals: each criterion gets a 0..1 value from metrics measured for this case. Used by the mock
 * judge; live judging ignores them.
 */
export function judgeSignals(feature: EvalFeatureValue, m: MetricMap): Record<string, number> {
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => typeof x === 'number');
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
  };
  switch (feature) {
    case 'assist': return { accuracy: m.fact_recall ?? 0, grounding: avg([m.exact_quote_rate, m.verification_rate]) };
    case 'grid': return { rationale: m.extraction_accuracy ?? 0 };
    case 'contract_review': return { label_fit: m.label_accuracy ?? 0, explanation: m.clause_exact_rate ?? 0 };
    case 'chronology': return { fidelity: (m.fact_recall ?? 0) * (m.quote_exact_rate ?? 1) };
  }
}
