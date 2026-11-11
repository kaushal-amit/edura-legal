/**
 * Work product drafted from a chronology's facts only (deep tier): chronology memo, witness interview
 * outline, issue summary. Each statement cites the facts' stored source passages; citation quotes are the
 * facts' exact quotes, so the source viewer highlights them exactly.
 */
import {
  CHRONOLOGY_DRAFT_LABELS, formatChronologyDate,
  type ChronologyDatePrecision, type ChronologyDraftKind, type ChronologyFactStatus, type Citation,
} from '@edura/shared';
import { buildCitations, CitationRegistry, formatCitable, overlap } from '../citations.js';
import { callLLM } from '../llm/index.js';
import { MOCK_PREFIX } from '../llm/mock.js';
import { modelFor } from '../routing.js';
import { verifyCitations } from '../verify.js';
import { chronologyUsage, type ChronologyLLMContext } from './extract.js';
import { CHRONOLOGY_DRAFT_SYSTEM } from './prompts.js';

export interface DraftFactInput {
  id: string;
  iso: string | null;
  precision: ChronologyDatePrecision;
  dateText: string;
  description: string;
  significance: string;
  status: ChronologyFactStatus;
  entities: string[];
  issues: string[];
  citations: Citation[];
}

export interface ChronologyDraftResult { title: string; markdown: string; citations: Citation[]; factCount: number }

const MAX_FACTS = 400;
const esc = (s: string) => s.replace(/[<>]/g, '');
const stripMock = (s: string) => s.replace(/^\(mock\)\s*/, '');

interface Numbered extends DraftFactInput { n: number; markers: number[] }

function factLine(f: Numbered): string {
  const date = formatChronologyDate(f.iso, f.precision);
  return `F${f.n} | ${date}${f.dateText && f.dateText !== date ? ` ("${esc(f.dateText)}")` : ''} | ${f.significance} | ${f.status} | ${esc(f.description)}`
    + `${f.entities.length ? ` | people/orgs: ${f.entities.map(esc).join('; ')}` : ''}`
    + `${f.issues.length ? ` | issues: ${f.issues.map(esc).join('; ')}` : ''}`
    + ` | cite: ${f.markers.length ? f.markers.map((m) => `[[c:${m}]]`).join(' ') : '(no source)'}`;
}

/** Deterministic mock draft built from the facts, with their markers. */
export function mockChronologyDraft(kind: ChronologyDraftKind, facts: Numbered[], ctx: { title: string; entityName?: string | null; issueName?: string | null }): string {
  const cite = (f: Numbered) => (f.markers.length ? ` ${f.markers.map((m) => `[[c:${m}]]`).join('')}` : ' (unsourced)');
  const line = (f: Numbered) => `- **${formatChronologyDate(f.iso, f.precision)}**: ${stripMock(f.description).replace(/\.?$/, '.')}${f.status === 'proposed' ? ' (unconfirmed)' : ''}${cite(f)}`;
  const key = facts.filter((f) => f.significance === 'key');
  const parts: string[] = [`# ${ctx.title}`, `${MOCK_PREFIX}Drafted from ${facts.length} fact${facts.length === 1 ? '' : 's'} in the chronology.`];
  if (!facts.length) return `${parts.join('\n\n')}\n\nThe chronology has no facts for this selection yet.`;
  if (kind === 'witness_outline') {
    parts.push(`## Background and role\n\n${ctx.entityName ? `${ctx.entityName} appears in ${facts.length} fact${facts.length === 1 ? '' : 's'}.` : 'Witness not specified.'}`);
    parts.push(`## Topics\n\n${facts.map((f, i) => `### ${i + 1}. ${formatChronologyDate(f.iso, f.precision)}\n\n${line(f)}\n- Ask: what did you know at this time, and who else was involved?`).join('\n\n')}`);
    parts.push(`## Documents to show the witness\n\n${[...new Set(facts.flatMap((f) => f.citations.map((c) => (c.target.kind === 'file' ? c.target.fileName : c.target.title))))].map((n) => `- ${n}`).join('\n') || '- None'}`);
  } else if (kind === 'issue_summary') {
    parts.push(`## What has to be shown\n\n${ctx.issueName ? `The facts relevant to ${ctx.issueName}.` : 'The facts relevant to each issue.'}`);
    parts.push(`## Facts in date order\n\n${facts.map(line).join('\n')}`);
    parts.push(`## Gaps in the evidence\n\n- ${facts.filter((f) => !f.markers.length).length} fact(s) have no source.`);
  } else {
    parts.push(`## Summary\n\n${(key.length ? key : facts).slice(0, 5).map(line).join('\n')}`);
    const byYear = new Map<string, Numbered[]>();
    for (const f of facts) {
      const y = f.iso?.slice(0, 4) ?? 'Undated';
      byYear.set(y, [...(byYear.get(y) ?? []), f]);
    }
    parts.push(`## Chronology\n\n${[...byYear.entries()].map(([y, fs]) => `### ${y}\n\n${fs.map(line).join('\n')}`).join('\n\n')}`);
    parts.push(`## Open points\n\n- ${facts.filter((f) => f.status === 'proposed').length} fact(s) are still unconfirmed.`);
  }
  return parts.join('\n\n');
}

/**
 * Draft from the given facts (already filtered and date-sorted by the caller). `passages` maps a chunk id
 * to its text, so the model and the verifier see the full passage; the citation quote is reset to the
 * fact's own exact quote afterwards.
 */
export async function generateChronologyDraft(a: ChronologyLLMContext & {
  kind: ChronologyDraftKind; chronologyName: string; perspective?: string; instructions?: string;
  entityName?: string | null; issueName?: string | null;
  facts: DraftFactInput[]; passages: Map<string, string>;
}): Promise<ChronologyDraftResult> {
  const registry = new CitationRegistry();
  /** Registry index → the fact quotes registered under it (several facts can share a chunk). */
  const quotesByIndex = new Map<number, string[]>();
  const facts: Numbered[] = a.facts.slice(0, MAX_FACTS).map((f, i) => {
    const markers: number[] = [];
    for (const c of f.citations) {
      // One citable per fact quote (not per chunk), so each statement points at its own passage. The model
      // and the verifier see the quote with a little surrounding context from the chunk.
      const chunkText = c.target.kind === 'file' ? a.passages.get(c.target.chunkId) : undefined;
      const at = chunkText && c.quote ? chunkText.indexOf(c.quote) : -1;
      const passage = chunkText && at >= 0
        ? chunkText.slice(Math.max(0, at - 200), Math.min(chunkText.length, at + c.quote.length + 200))
        : c.quote || chunkText || '';
      const item = registry.addTarget(c.target, passage, { key: c.quote || undefined });
      if (!markers.includes(item.index)) markers.push(item.index);
      if (c.quote) quotesByIndex.set(item.index, [...new Set([...(quotesByIndex.get(item.index) ?? []), c.quote])]);
    }
    return { ...f, n: i + 1, markers };
  });

  const label = CHRONOLOGY_DRAFT_LABELS[a.kind];
  const subject = a.kind === 'witness_outline' ? a.entityName : a.kind === 'issue_summary' ? a.issueName : null;
  const title = `${label}: ${subject ?? a.chronologyName}`.slice(0, 300);
  const context = [
    `Chronology: ${esc(a.chronologyName)}`,
    a.perspective?.trim() ? `Case theory / perspective: ${esc(a.perspective.trim().slice(0, 2000))}` : '',
    `Document to write: ${a.kind} (${label})${subject ? ` about ${esc(subject)}` : ''}`,
    `Title: ${esc(title)}`,
    a.instructions?.trim() ? `Instructions: ${esc(a.instructions.trim().slice(0, 3000))}` : '',
  ].filter(Boolean).join('\n');

  const res = await callLLM({
    task: 'chronology', tier: 'deep', model: modelFor('deep', a.allowed), system: CHRONOLOGY_DRAFT_SYSTEM,
    messages: [{
      role: 'user',
      content: `${context}\n\n<facts>\n${facts.map(factLine).join('\n') || '(no facts)'}\n</facts>\n\nSources:\n\n${registry.all().map((i) => formatCitable(i, 1500)).join('\n\n') || '(none)'}`,
    }],
    maxTokens: 16_000, signal: a.signal,
    mock: { reply: mockChronologyDraft(a.kind, facts, { title, entityName: a.entityName, issueName: a.issueName }) },
  }, chronologyUsage(a));

  const markdown = res.text.trim() || `# ${title}\n\n(no content)`;
  const build = buildCitations(markdown, registry);
  const verified = build.citations.length ? await verifyCitations(build, registry, { allowed: a.allowed, usage: chronologyUsage(a), signal: a.signal }) : [];
  const citations = verified.map((c) => {
    const quotes = quotesByIndex.get(c.index);
    if (!quotes?.length) return c;
    const claim = (build.claims.get(c.index) ?? []).join(' ');
    const best = quotes.length === 1 ? quotes[0]! : [...quotes].sort((x, y) => overlap(claim, y) - overlap(claim, x))[0]!;
    return { ...c, quote: best };
  });
  return { title, markdown: build.text, citations, factCount: facts.length };
}
