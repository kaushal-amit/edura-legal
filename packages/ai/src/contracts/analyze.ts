/**
 * The LLM layer of contract intelligence: one call per task, each with a structured-output schema and a
 * deterministic mock reply computed from the real retrieved text. No contract-table writes here
 * (see review.ts for the orchestrator).
 */
import { getFileChunks, hybridSearch, type RetrievedChunk } from '@edura/retrieval';
import {
  CONTRACT_FINDING_LABELS, CONTRACT_RISK_LEVELS, OBLIGATION_CATEGORIES, PlaybookRuleInputSchema,
  type Citation, type ContractFindingLabel, type ContractRiskLevel, type ModelTier, type ObligationCategory,
  type PlaybookRuleInput,
} from '@edura/shared';
import {
  buildCitations, CitationRegistry, formatCitable, markerIndices, sanitizeMarkers, stripMarkers, type CitableItem,
} from '../citations.js';
import { extractJson } from '../json.js';
import { callLLM, isMockLLM } from '../llm/index.js';
import { organisationContextBlock } from '../context-p8.js'; // Phase 8 - H
import { modelFor } from '../routing.js';
import { verifyCitations } from '../verify.js';
import { actingForBlock, describeParty, detectPartiesWithLabels, type ActingFor } from '../party-p14.js'; // Phase 14 — P1
import { cleanPartyName, type DetectedParty } from '@edura/shared';
import {
  detectParties, findExact, mockIntake, mockObligations, mockPlaybookFromText, mockRuleFinding, mockSummary, resolveClauseText,
  type ContractRuleLike, type IndexedPassage, type SummaryFindingInput,
} from './heuristics.js';
import {
  CONTRACT_INTAKE_SYSTEM, CONTRACT_OBLIGATIONS_SCHEMA, CONTRACT_OBLIGATIONS_SYSTEM, CONTRACT_PLAYBOOK_SCHEMA,
  CONTRACT_PLAYBOOK_SYSTEM, CONTRACT_RULE_SCHEMA, CONTRACT_RULE_SYSTEM, CONTRACT_SUMMARY_SCHEMA, CONTRACT_SUMMARY_SYSTEM,
  contractIntakeSchema,
} from './prompts.js';

const FEATURE = 'contracts';

interface Ctx { workspaceId: string; userId?: string | null; allowed?: ModelTier[]; signal?: AbortSignal }

function usage(c: Ctx) {
  return { workspaceId: c.workspaceId, userId: c.userId ?? null, feature: FEATURE };
}

function toPassages(items: CitableItem[], chunks: RetrievedChunk[]): IndexedPassage[] {
  const section = new Map(chunks.map((c) => [c.chunkId, c.section]));
  return items.map((i) => ({ index: i.index, text: i.text, section: i.target.kind === 'file' ? section.get(i.target.chunkId) ?? null : null }));
}

/**
 * Point each citation's quote at the clause itself when the cited passage contains it, so the source
 * viewer highlights exactly the clause the finding is about.
 */
export function anchorQuotesToClause(citations: Citation[], registry: CitationRegistry, clause: string | null): Citation[] {
  if (!clause) return citations;
  return citations.map((c) => {
    const item = registry.get(c.index);
    const hit = item ? findExact(item.text, clause) : null;
    return hit ? { ...c, quote: item!.text.slice(hit.start, hit.end) } : c;
  });
}

// ───────────────────────── Per-rule finding ─────────────────────────

export interface ContractRuleResult {
  label: ContractFindingLabel;
  clauseText: string | null;
  clauseExact: boolean;
  explanation: string;
  suggestedRedline: string | null;
  citations: Citation[];
}

export function ruleQuery(rule: ContractRuleLike): string {
  return `${rule.title}. ${rule.standardPosition} ${rule.redFlags.join('; ')}`.slice(0, 1200);
}

function ruleBlock(rule: ContractRuleLike): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `  - ${x}`).join('\n') : '  (none)');
  return `<rule severity="${rule.severity}">
Topic: ${rule.title}
Standard position: ${rule.standardPosition}
Fallback positions:
${list(rule.fallbackPositions)}
Red flags:
${list(rule.redFlags)}
Guidance: ${rule.guidance || '(none)'}
</rule>`;
}

/** Evaluate one playbook rule against one contract file (retrieval → structured call → verified citations). */
export async function analyzeContractRule(a: Ctx & {
  fileId: string; fileName: string; rule: ContractRuleLike; fullText: string | null;
}): Promise<ContractRuleResult> {
  const registry = new CitationRegistry();
  let chunks = await hybridSearch({ workspaceId: a.workspaceId, query: ruleQuery(a.rule), fileIds: [a.fileId], k: 8 });
  if (!chunks.length) chunks = await getFileChunks(a.fileId, { limit: 8 });
  const items = chunks.map((c) => registry.addChunk(c));
  const passages = toPassages(items, chunks);
  const orgContext = await organisationContextBlock(a.workspaceId, a.userId); // Phase 8 - H: organisation context in contract review

  const res = await callLLM({
    task: 'contract', tier: 'standard', model: modelFor('standard', a.allowed), system: orgContext ? `${CONTRACT_RULE_SYSTEM}\n\n${orgContext}` : CONTRACT_RULE_SYSTEM, // Phase 8 - H
    messages: [{
      role: 'user',
      content: `Contract: ${a.fileName}\n\n${ruleBlock(a.rule)}\n\nPassages retrieved from the contract:\n\n${items.map((i) => formatCitable(i, 4000)).join('\n\n') || '(no text could be extracted from the contract)'}`,
    }],
    maxTokens: 4000, jsonSchema: CONTRACT_RULE_SCHEMA, signal: a.signal,
    mock: { reply: mockRuleFinding(a.rule, passages) },
  }, usage(a));

  const parsed = extractJson<{ label?: string; clauseText?: string | null; explanation?: string; suggestedRedline?: string | null }>(res.text);
  if (!parsed || !(CONTRACT_FINDING_LABELS as readonly string[]).includes(String(parsed.label))) {
    throw new Error('The model returned an unreadable finding');
  }
  const label = parsed.label as ContractFindingLabel;
  const resolved = label === 'not_found'
    ? { text: null, exact: false, passageIndex: null }
    : resolveClauseText(parsed.clauseText ?? null, passages, a.fullText);

  let explanationRaw = String(parsed.explanation ?? '').trim() || '(no explanation given)';
  let build = buildCitations(explanationRaw, registry);
  // Every located clause must be traceable to its passage, even if the model forgot the marker.
  if (resolved.passageIndex && !build.citations.some((c) => c.index === resolved.passageIndex)) {
    explanationRaw = `${explanationRaw.replace(/\s+$/, '')} [[c:${resolved.passageIndex}]]`;
    build = buildCitations(explanationRaw, registry);
  }
  const verified = build.citations.length ? await verifyCitations(build, registry, { allowed: a.allowed, usage: usage(a), signal: a.signal }) : [];

  let redline = parsed.suggestedRedline ? stripMarkers(String(parsed.suggestedRedline)).trim() : null;
  if (label === 'aligned' || !redline || (resolved.text && redline === resolved.text.trim())) redline = null;

  return {
    label,
    clauseText: resolved.text,
    clauseExact: resolved.exact,
    explanation: build.text,
    suggestedRedline: redline,
    citations: anchorQuotesToClause(verified, registry, resolved.text),
  };
}

// ───────────────────────── Review summary ─────────────────────────

export interface ContractSummaryFinding {
  ruleTitle: string;
  severity: 'low' | 'medium' | 'high';
  label: ContractFindingLabel | null;
  clauseText: string | null;
  explanation: string | null;
  citations: Citation[];
}

export interface ContractSummaryResult { riskLevel: ContractRiskLevel; markdown: string; citations: Citation[] }

/** Overall risk, top issues and negotiation strategy (deep tier), citing the findings' sources. */
export async function summarizeContractFindings(a: Ctx & {
  title: string; counterparty: string; findings: ContractSummaryFinding[];
  /** Phase 14 — P1: the party we act for (null = neutral summary; undefined = not resolved, Phase 2 behaviour). */
  actingFor?: ActingFor | null;
}): Promise<ContractSummaryResult> {
  const registry = new CitationRegistry();
  const inputs: SummaryFindingInput[] = [];
  const blocks: string[] = [];
  a.findings.forEach((f, i) => {
    const remap = new Map<number, number>();
    for (const c of f.citations) remap.set(c.index, registry.addTarget(c.target, c.quote).index);
    const explanation = (f.explanation ?? '').replace(/\[\[c:(\d+)\]\]/g, (m, n: string) => (remap.has(Number(n)) ? `[[c:${remap.get(Number(n))}]]` : ''));
    inputs.push({ ruleTitle: f.ruleTitle, severity: f.severity, label: f.label, explanation, cites: [...remap.values()] });
    blocks.push(`<finding n="${i + 1}" rule="${f.ruleTitle.replace(/"/g, "'")}" severity="${f.severity}" label="${f.label ?? 'error'}">\nClause: ${f.clauseText ? f.clauseText.slice(0, 1500) : '(not found)'}\nAssessment: ${explanation || '(none)'}\n</finding>`);
  });

  const res = await callLLM({
    task: 'contract', tier: 'deep', model: modelFor('deep', a.allowed), system: CONTRACT_SUMMARY_SYSTEM,
    messages: [{
      role: 'user',
      content: `${a.actingFor !== undefined ? `${actingForBlock(a.actingFor)}\n\n` : ''}Contract: ${a.title}${a.counterparty ? `\nCounterparty: ${a.counterparty}` : ''}\n\nFindings:\n\n${blocks.join('\n\n')}\n\nSources:\n\n${registry.all().map((i) => formatCitable(i, 1200)).join('\n\n') || '(none)'}`,
    }],
    maxTokens: 6000, jsonSchema: CONTRACT_SUMMARY_SCHEMA, signal: a.signal,
    mock: { reply: partyMockSummary(mockSummary(a.title, inputs), a.actingFor) },
  }, usage(a));
  const parsed = extractJson<{ riskLevel?: string; overview?: string; topIssues?: { title?: string; detail?: string }[]; negotiationStrategy?: string }>(res.text);
  if (!parsed) throw new Error('The model returned an unreadable summary');
  const riskLevel = (CONTRACT_RISK_LEVELS as readonly string[]).includes(String(parsed.riskLevel)) ? parsed.riskLevel as ContractRiskLevel : 'medium';
  const issues = (parsed.topIssues ?? []).filter((t) => t?.title).slice(0, 6);
  const markdown = [
    String(parsed.overview ?? '').trim(),
    issues.length ? `### Top issues\n\n${issues.map((t, i) => `${i + 1}. **${String(t.title).trim()}**: ${String(t.detail ?? '').trim()}`).join('\n')}` : '',
    parsed.negotiationStrategy ? `### Negotiation strategy\n\n${String(parsed.negotiationStrategy).trim()}` : '',
  ].filter(Boolean).join('\n\n');
  const build = buildCitations(markdown, registry);
  const citations = build.citations.length ? await verifyCitations(build, registry, { allowed: a.allowed, usage: usage(a), signal: a.signal }) : [];
  return { riskLevel, markdown: build.text, citations };
}

/** Phase 14 — P1: the mock summary frames the overview for our side, or says it is neutral. */
function partyMockSummary<T extends { overview: string }>(s: T, p: ActingFor | null | undefined): T {
  if (p === undefined) return s;
  return { ...s, overview: `${s.overview} ${p ? `Risk is assessed for ${describeParty(p)}.` : 'The party we act for is not recorded, so this summary is neutral.'}` };
}

// ───────────────────────── Intake ─────────────────────────

export interface ContractIntakeResult {
  title: string; counterparty: string; contractType: string; playbookId: string | null; detectedBy: 'model' | 'mock';
  /** Phase 14 — P1: the contracting parties named in the opening (options for "We act for"). */
  parties: DetectedParty[];
}

/** Phase 14 — P1: deterministic parties (defined terms when present, else the "between A and B" names). */
export function mockIntakeParties(text: string): DetectedParty[] {
  const labelled = detectPartiesWithLabels(text);
  if (labelled.length) return labelled;
  return detectParties(text).map((name) => ({ name, label: '' }));
}

/** Detect title, counterparty and type, and suggest a playbook (fast tier). */
export async function detectContractIntake(a: Ctx & {
  fileName: string; text: string; playbooks: { id: string; name: string; contractType: string; description?: string }[];
}): Promise<ContractIntakeResult> {
  const ids = a.playbooks.map((p) => p.id);
  const res = await callLLM({
    task: 'contract', tier: 'fast', model: modelFor('fast', a.allowed), system: CONTRACT_INTAKE_SYSTEM,
    messages: [{
      role: 'user',
      content: `File name: ${a.fileName}\n\nPlaybooks:\n${a.playbooks.map((p) => `- id=${p.id} | ${p.name} | type: ${p.contractType}${p.description ? ` | ${p.description.slice(0, 200)}` : ''}`).join('\n') || '(none)'}\n\n<contract_opening>\n${a.text.slice(0, 8000)}\n</contract_opening>`,
    }],
    maxTokens: 600, jsonSchema: contractIntakeSchema(ids), signal: a.signal,
    mock: { reply: { ...mockIntake(a), parties: mockIntakeParties(a.text) } },
  }, usage(a));
  const p = extractJson<{ title?: string; counterparty?: string; contractType?: string; playbookId?: string | null; parties?: { name?: unknown; label?: unknown }[] }>(res.text) ?? {};
  const parties = (Array.isArray(p.parties) ? p.parties : [])
    .map((x) => ({ name: cleanPartyName(x?.name), label: cleanPartyName(x?.label, 80) })).filter((x) => x.name).slice(0, 8);
  return {
    title: String(p.title ?? '').trim().slice(0, 300) || a.fileName,
    counterparty: String(p.counterparty ?? '').trim().slice(0, 300),
    contractType: String(p.contractType ?? '').trim().slice(0, 120) || 'General',
    playbookId: p.playbookId && ids.includes(p.playbookId) ? p.playbookId : null,
    detectedBy: isMockLLM() ? 'mock' : 'model',
    parties: parties.length ? parties : mockIntakeParties(a.text),
  };
}

// ───────────────────────── Obligations ─────────────────────────

export interface ContractObligationResult {
  party: string; description: string; category: ObligationCategory; dueDate: string | null; timing: string; citations: Citation[];
}

const OBLIGATION_BATCH_CHARS = 45_000;
const OBLIGATION_MAX_BATCHES = 4;

/** Each party's obligations with citations (standard tier), over the whole contract in ordered batches. */
export async function extractContractObligations(a: Ctx & { fileId: string; fileName: string; parties?: string[] }): Promise<ContractObligationResult[]> {
  const chunks = await getFileChunks(a.fileId, { limit: 400 });
  const registry = new CitationRegistry();
  const items = chunks.map((c) => registry.addChunk(c));
  const batches: CitableItem[][] = [];
  let cur: CitableItem[] = []; let size = 0;
  for (const it of items) {
    if (size + it.text.length > OBLIGATION_BATCH_CHARS && cur.length) { batches.push(cur); cur = []; size = 0; }
    cur.push(it); size += it.text.length;
  }
  if (cur.length) batches.push(cur);

  const raw: Omit<ContractObligationResult, 'citations'>[] = [];
  for (const batch of batches.slice(0, OBLIGATION_MAX_BATCHES)) {
    const passages = toPassages(batch, chunks);
    const res = await callLLM({
      task: 'contract', tier: 'standard', model: modelFor('standard', a.allowed), system: CONTRACT_OBLIGATIONS_SYSTEM,
      messages: [{ role: 'user', content: `Contract: ${a.fileName}${a.parties?.length ? `\nParties: ${a.parties.join('; ')}` : ''}\n\n${batch.map((i) => formatCitable(i, 6000)).join('\n\n')}` }],
      maxTokens: 8000, jsonSchema: CONTRACT_OBLIGATIONS_SCHEMA, signal: a.signal,
      mock: { reply: { obligations: mockObligations(passages, a.parties ?? []) } },
    }, usage(a));
    const parsed = extractJson<{ obligations?: Array<Record<string, unknown>> }>(res.text);
    for (const o of parsed?.obligations ?? []) {
      const description = sanitizeMarkers(String(o.description ?? '').replace(/\s+/g, ' ').trim(), (n) => registry.has(n));
      if (!description) continue;
      const due = typeof o.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.dueDate) ? o.dueDate : null;
      raw.push({
        party: String(o.party ?? '').trim().slice(0, 200),
        description: description.slice(0, 2000),
        category: (OBLIGATION_CATEGORIES as readonly string[]).includes(String(o.category)) ? o.category as ObligationCategory : 'other',
        dueDate: due,
        timing: String(o.timing ?? '').trim().slice(0, 300),
      });
    }
  }
  if (!raw.length) return [];
  // One citation build + verification pass for all of them (one claim per line).
  const build = buildCitations(raw.map((o) => o.description).join('\n'), registry);
  const verified = build.citations.length ? await verifyCitations(build, registry, { allowed: a.allowed, usage: usage(a), signal: a.signal }) : [];
  const byIndex = new Map(verified.map((c) => [c.index, c]));
  return raw.map((o) => ({ ...o, citations: markerIndices(o.description).map((n) => byIndex.get(n)).filter((c): c is Citation => !!c) }));
}

// ───────────────────────── Playbook generation ─────────────────────────

export interface GeneratedPlaybook {
  name: string; description: string; contractType: string; partySide: string; rules: PlaybookRuleInput[];
}

/** Draft a playbook from a gold-standard contract (deep tier). */
export async function generatePlaybookFromContract(a: Ctx & { fileName: string; text: string; name?: string; partySide?: string }): Promise<GeneratedPlaybook> {
  const text = a.text.slice(0, 120_000);
  const res = await callLLM({
    task: 'contract', tier: 'deep', model: modelFor('deep', a.allowed), system: CONTRACT_PLAYBOOK_SYSTEM,
    messages: [{ role: 'user', content: `Gold-standard contract: ${a.fileName}${a.partySide ? `\nWe act for the: ${a.partySide}` : ''}\n\n<contract>\n${text}\n</contract>` }],
    maxTokens: 12_000, jsonSchema: CONTRACT_PLAYBOOK_SCHEMA, signal: a.signal,
    mock: { reply: mockPlaybookFromText(a.fileName, text) },
  }, usage(a));
  const p = extractJson<{ name?: string; description?: string; contractType?: string; partySide?: string; rules?: unknown[] }>(res.text);
  if (!p) throw new Error('The model returned an unreadable playbook');
  const rules: PlaybookRuleInput[] = [];
  for (const r of p.rules ?? []) {
    const ok = PlaybookRuleInputSchema.safeParse(r);
    if (ok.success) rules.push(ok.data);
    if (rules.length >= 15) break;
  }
  if (!rules.length) throw new Error('No playbook rules could be drafted from this document');
  return {
    name: (a.name?.trim() || String(p.name ?? '').trim() || `${a.fileName} playbook`).slice(0, 200),
    description: String(p.description ?? '').slice(0, 2000),
    contractType: String(p.contractType ?? 'General').slice(0, 120) || 'General',
    partySide: (a.partySide?.trim() || String(p.partySide ?? '')).slice(0, 120),
    rules,
  };
}
