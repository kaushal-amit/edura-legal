/**
 * Phase 7 — D: per-rule analysis with review parameters (D1), the structured rule ladder (D2), review modes and
 * follow-up targets (D3). One structured call per rule. The deterministic mock reply reuses the Phase 2 heuristic
 * on the same passages, so with default parameters it gives exactly the Phase 2 labels and redlines.
 */
import { getFileChunks, hybridSearch, type RetrievedChunk } from '@edura/retrieval';
import {
  CONTRACT_FINDING_LABELS, MATCHED_POSITION_KINDS,
  type Citation, type ContractFindingLabel, type MatchedPosition, type MatchedPositionKind, type ModelTier, type ReviewMode,
  type ReviewParams, type ReviewRule, type RuleTarget, type FindingStance,
} from '@edura/shared';
import {
  buildCitations, CitationRegistry, formatCitable, overlap, stripMarkers, type CitableItem,
} from '../citations.js';
import { anchorQuotesToClause, ruleQuery } from '../contracts/analyze.js';
import { clauseUnits, mockRuleFinding, MOCK, resolveClauseText, type IndexedPassage } from '../contracts/heuristics.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { organisationContextBlock } from '../context-p8.js'; // Phase 8 - H
import { modelFor } from '../routing.js';
import { verifyCitations } from '../verify.js';
import { P7_RULE_SCHEMA, P7_RULE_SYSTEM } from './prompts.js';
import { actingForBlock, describeParty, stanceForLabel, STANCE_TEXT, type ActingFor } from '../party-p14.js'; // Phase 14 — P1

const FEATURE = 'contracts';

export interface P7Ctx { workspaceId: string; userId?: string | null; allowed?: ModelTier[]; signal?: AbortSignal }

/** Everything about how one rule is assessed in this review. */
export interface P7ReviewContext {
  params: ReviewParams;
  mode: ReviewMode;
  /** Follow-up: re-run against this position instead of the standard one. */
  target: RuleTarget | null;
  instruction: string | null;
  /** Changes already accepted in this review (other rules). */
  agreed: { ruleTitle: string; text: string }[];
  /**
   * Phase 14 — P1: the party we act for (null = not stated: neutral review). Undefined keeps the Phase 7 behaviour
   * (only the free-text review parameter), e.g. playbook builder test runs.
   */
  actingFor?: ActingFor | null;
}

export const DEFAULT_P7_CONTEXT: P7ReviewContext = {
  params: { party: '', paper: 'unknown', round: 1, strictness: 'balanced', precedentFileIds: [] },
  mode: 'full', target: null, instruction: null, agreed: [],
};

export interface P7RuleResult {
  label: ContractFindingLabel;
  matched: MatchedPosition;
  clauseText: string | null;
  clauseExact: boolean;
  explanation: string;
  suggestedRedline: string | null;
  citations: Citation[];
  /** Phase 14 — P1: stance towards the party we act for ('unknown' = neutral). */
  stance: FindingStance;
}

const usage = (c: P7Ctx) => ({ workspaceId: c.workspaceId, userId: c.userId ?? null, feature: FEATURE });

/** The rule with the follow-up target as its standard position (a fallback target drops the fallbacks above it). */
export function effectiveRule(rule: ReviewRule, target: RuleTarget | null): ReviewRule {
  if (!target || target.kind === 'standard' || !target.text.trim()) return rule;
  if (target.kind === 'fallback' && target.fallbackIndex !== null) {
    const rest = rule.fallbacks.slice(target.fallbackIndex + 1);
    return { ...rule, standardPosition: target.text, fallbacks: rest, fallbackPositions: rest.map((f) => f.position) };
  }
  return { ...rule, standardPosition: target.text };
}

/** Where a located clause sits on the ladder (deterministic; used by the mock and as a fallback). */
export function classifyClause(rule: ReviewRule, label: ContractFindingLabel, clauseText: string | null): MatchedPosition {
  if (label === 'not_found' || !clauseText) return { kind: rule.absenceAcceptable ? 'absent_ok' : 'missing', fallbackIndex: null };
  const flags = rule.unacceptable.map((u) => overlap(u.deviation, clauseText));
  if (flags.some((o) => o >= 0.6)) return { kind: 'unacceptable', fallbackIndex: null };
  if (label === 'aligned') return { kind: 'standard', fallbackIndex: null };
  let best = -1; let bestScore = 0;
  rule.fallbacks.forEach((f, i) => { const o = overlap(f.position, clauseText); if (o > bestScore) { best = i; bestScore = o; } });
  if (best >= 0 && bestScore >= 0.5) return { kind: 'fallback', fallbackIndex: best };
  return { kind: label === 'deviates' ? 'unacceptable' : 'outside', fallbackIndex: null };
}

/**
 * Deterministic policy applied after the model (and the mock): absence, strictness and redline-only mode.
 * With balanced strictness, full mode and absence not acceptable it changes nothing.
 */
export function applyReviewPolicy(
  r: { label: ContractFindingLabel; matched: MatchedPosition; suggestedRedline: string | null },
  rule: ReviewRule, ctx: Pick<P7ReviewContext, 'params' | 'mode'>,
): { label: ContractFindingLabel; matched: MatchedPosition; suggestedRedline: string | null; notes: string[] } {
  let { label, matched, suggestedRedline } = r;
  const notes: string[] = [];
  if (label === 'not_found' || matched.kind === 'absent_ok' || matched.kind === 'missing') {
    if (rule.absenceAcceptable && (label === 'not_found' || matched.kind === 'absent_ok')) {
      matched = { kind: 'absent_ok', fallbackIndex: null };
      if (label !== 'aligned') notes.push('The playbook accepts that this clause is absent.');
      label = 'aligned'; suggestedRedline = null;
    } else if (label === 'not_found') {
      matched = { kind: 'missing', fallbackIndex: null };
    }
  }
  if (matched.kind === 'unacceptable' && label !== 'deviates') { label = 'deviates'; }
  const strictness = ctx.params.strictness;
  if (strictness === 'lenient' && matched.kind === 'fallback' && label === 'needs_review') {
    label = 'aligned'; suggestedRedline = null;
    notes.push('Lenient review: an acceptable fallback is treated as aligned.');
  }
  if (strictness === 'strict' && label === 'needs_review' && matched.kind !== 'fallback') {
    label = 'deviates';
    notes.push('Strict review: a clause short of the standard position without a matching fallback deviates.');
  }
  if (ctx.mode === 'redline_only' && suggestedRedline
    && (label === 'aligned' || ['standard', 'fallback', 'absent_ok'].includes(matched.kind))) {
    suggestedRedline = null;
    notes.push('Redline-only review: an acceptable position is left as negotiated.');
  }
  if (label === 'aligned') suggestedRedline = null;
  return { label, matched, suggestedRedline, notes };
}

/** Mock reply: the Phase 2 heuristic on the effective rule, placed on the ladder, then the policy. */
export function mockRuleFindingP7(rule: ReviewRule, passages: IndexedPassage[], ctx: P7ReviewContext, precedent: IndexedPassage[] = []): {
  label: ContractFindingLabel; matchedPosition: MatchedPosition; clauseText: string | null; explanation: string; suggestedRedline: string | null;
  stance?: FindingStance;
} {
  const eff = effectiveRule(rule, ctx.target);
  const base = mockRuleFinding(eff, passages);
  const matched = classifyClause(eff, base.label, base.clauseText);
  const policy = applyReviewPolicy({ label: base.label, matched, suggestedRedline: base.suggestedRedline }, eff, ctx);
  const extra: string[] = [...policy.notes];
  if (ctx.target && ctx.target.kind !== 'standard') extra.push(`Re-assessed against the ${ctx.target.kind === 'fallback' ? `fallback ${(ctx.target.fallbackIndex ?? 0) + 1}` : 'requested'} position.`);
  if (ctx.agreed.length) extra.push(`${ctx.agreed.length} agreed change${ctx.agreed.length === 1 ? '' : 's'} taken into account.`);
  const prec = precedent.length ? precedent.map((p) => ({ p, o: overlap(eff.title, p.text) })).sort((a, b) => b.o - a.o)[0] : undefined;
  if (prec && prec.o > 0) {
    const unit = clauseUnits(prec.p.text).filter((u) => !u.heading).map((u) => prec.p.text.slice(u.start, u.end))
      .sort((a, b) => overlap(eff.title, b) - overlap(eff.title, a))[0];
    if (unit) extra.push(`Precedent wording: "${unit.length > 200 ? `${unit.slice(0, 200).replace(/\s+\S*$/, '')}…` : unit}" [[c:${prec.p.index}]].`);
  }
  // Phase 14 — P1: the finding takes our side (or says it is neutral). Only when the party context was resolved.
  let stance: FindingStance | undefined;
  if (ctx.actingFor !== undefined) {
    stance = stanceForLabel(policy.label, !!ctx.actingFor);
    extra.push(ctx.actingFor
      ? `Assessed for ${describeParty(ctx.actingFor)}: ${STANCE_TEXT[stance]}.${policy.suggestedRedline ? ` The redline protects ${ctx.actingFor.name}.` : ''}`
      : 'The party we act for is not recorded, so this assessment is neutral.');
  }
  return {
    label: policy.label,
    matchedPosition: policy.matched,
    clauseText: base.clauseText,
    explanation: extra.length ? `${base.explanation} ${extra.join(' ')}`.trim() : base.explanation,
    suggestedRedline: policy.suggestedRedline,
    ...(stance ? { stance } : {}),
  };
}

function list<T>(xs: T[], f: (x: T, i: number) => string): string {
  return xs.length ? xs.map((x, i) => `  ${i + 1}. ${f(x, i)}`).join('\n') : '  (none)';
}

/** The rule ladder, review parameters and agreed changes as the model sees them. */
export function ruleContextBlock(rule: ReviewRule, ctx: P7ReviewContext): string {
  const eff = effectiveRule(rule, ctx.target);
  const p = ctx.params;
  const paper = p.paper === 'ours' ? 'our own form' : p.paper === 'theirs' ? "the counterparty's paper" : 'not known';
  // Phase 14 — P1: the resolved party (contract → review parameter → matter → workspace) wins over the free text.
  const weActFor = ctx.actingFor !== undefined
    ? (ctx.actingFor ? describeParty(ctx.actingFor) : '(not stated)')
    : (p.party.replace(/[<>\r\n]/g, ' ').trim() || '(not stated)');
  return [
    ...(ctx.actingFor !== undefined ? [actingForBlock(ctx.actingFor)] : []),
    `<review_parameters>\nWe act for: ${weActFor}\nPaper: ${paper}\nNegotiation round: ${p.round}\nStrictness: ${p.strictness}\nMode: ${ctx.mode}\n</review_parameters>`,
    `<rule severity="${eff.severity}">\nTopic: ${eff.title}\nStandard position: ${eff.standardPosition}\nFallback positions (in order):\n${list(eff.fallbacks, (f) => `${f.position}${f.note ? ` [when: ${f.note}]` : ''}`)}\nUnacceptable deviations:\n${list(eff.unacceptable, (u) => `${u.deviation}${u.reason ? ` [why: ${u.reason}]` : ''}`)}\nAbsence of the clause: ${eff.absenceAcceptable ? 'acceptable' : 'not acceptable'}\nGuidance: ${eff.guidance || '(none)'}\n</rule>`,
    ctx.target && ctx.target.kind !== 'standard'
      ? `The reviewer asked to re-assess this rule against the position above (${ctx.target.kind === 'fallback' ? `fallback ${(ctx.target.fallbackIndex ?? 0) + 1}` : 'a custom position'}) instead of the playbook's standard position.`
      : '',
    ctx.instruction ? `Reviewer's instruction for this rule: ${ctx.instruction}` : '',
    ctx.agreed.length ? `<agreed_changes>\n${ctx.agreed.map((a) => `- ${a.ruleTitle}: ${a.text.slice(0, 800)}`).join('\n')}\n</agreed_changes>` : '',
  ].filter(Boolean).join('\n\n');
}

function toPassages(items: CitableItem[], chunks: RetrievedChunk[]): IndexedPassage[] {
  const section = new Map(chunks.map((c) => [c.chunkId, c.section]));
  return items.map((i) => ({ index: i.index, text: i.text, section: i.target.kind === 'file' ? section.get(i.target.chunkId) ?? null : null }));
}

interface CoreInput extends P7Ctx {
  fileName: string; rule: ReviewRule; ctx: P7ReviewContext; fullText: string | null;
  registry: CitationRegistry; contractItems: CitableItem[]; passages: IndexedPassage[];
  precedentItems: CitableItem[]; verify: boolean;
}

async function analyzeCore(a: CoreInput): Promise<P7RuleResult> {
  const orgContext = await organisationContextBlock(a.workspaceId, a.userId); // Phase 8 - H: organisation context in playbook review
  const precedentPassages = a.precedentItems.map((i) => ({ index: i.index, text: i.text }));
  const res = await callLLM({
    task: 'contract', tier: 'standard', model: modelFor('standard', a.allowed), system: orgContext ? `${P7_RULE_SYSTEM}\n\n${orgContext}` : P7_RULE_SYSTEM, // Phase 8 - H
    messages: [{
      role: 'user',
      content: [
        `Contract: ${a.fileName}`,
        ruleContextBlock(a.rule, a.ctx),
        `Passages retrieved from the contract:\n\n${a.contractItems.map((i) => formatCitable(i, 4000)).join('\n\n') || '(no text could be extracted from the contract)'}`,
        a.precedentItems.length ? `Precedent passages (wording agreed in earlier deals; for comparison only):\n\n${a.precedentItems.map((i) => formatCitable(i, 2000)).join('\n\n')}` : '',
      ].filter(Boolean).join('\n\n'),
    }],
    maxTokens: 4000, jsonSchema: P7_RULE_SCHEMA, signal: a.signal,
    mock: { reply: mockRuleFindingP7(a.rule, a.passages, a.ctx, precedentPassages) },
  }, usage(a));

  const parsed = extractJson<{
    label?: string; matchedPosition?: { kind?: string; fallbackIndex?: number | null }; clauseText?: string | null; explanation?: string; suggestedRedline?: string | null;
    stance?: string;
  }>(res.text);
  if (!parsed || !(CONTRACT_FINDING_LABELS as readonly string[]).includes(String(parsed.label))) throw new Error('The model returned an unreadable finding');
  const eff = effectiveRule(a.rule, a.ctx.target);
  const rawLabel = parsed.label as ContractFindingLabel;
  const resolved = rawLabel === 'not_found'
    ? { text: null, exact: false, passageIndex: null }
    : resolveClauseText(parsed.clauseText ?? null, a.passages, a.fullText);
  const mk = parsed.matchedPosition?.kind;
  let matched: MatchedPosition = mk && (MATCHED_POSITION_KINDS as readonly string[]).includes(mk)
    ? { kind: mk as MatchedPositionKind, fallbackIndex: typeof parsed.matchedPosition?.fallbackIndex === 'number' ? parsed.matchedPosition.fallbackIndex : null }
    : classifyClause(eff, rawLabel, resolved.text);
  if (matched.kind === 'fallback' && (matched.fallbackIndex === null || matched.fallbackIndex < 0 || matched.fallbackIndex >= eff.fallbacks.length)) {
    matched = { kind: 'fallback', fallbackIndex: eff.fallbacks.length ? 0 : null };
    if (!eff.fallbacks.length) matched = { kind: 'outside', fallbackIndex: null };
  }
  let redline = parsed.suggestedRedline ? stripMarkers(String(parsed.suggestedRedline)).trim() : null;
  if (!redline || (resolved.text && redline === resolved.text.trim())) redline = null;
  const policy = applyReviewPolicy({ label: rawLabel, matched, suggestedRedline: redline }, eff, a.ctx);

  let explanationRaw = String(parsed.explanation ?? '').trim() || '(no explanation given)';
  let build = buildCitations(explanationRaw, a.registry);
  if (resolved.passageIndex && !build.citations.some((c) => c.index === resolved.passageIndex)) {
    explanationRaw = `${explanationRaw.replace(/\s+$/, '')} [[c:${resolved.passageIndex}]]`;
    build = buildCitations(explanationRaw, a.registry);
  }
  const verified = a.verify && build.citations.length
    ? await verifyCitations(build, a.registry, { allowed: a.allowed, usage: usage(a), signal: a.signal })
    : build.citations;
  // Phase 14 — P1: stance as the model gave it (forced to 'unknown' for a neutral review), else from the label.
  const hasParty = !!a.ctx.actingFor;
  const given = (['favourable', 'balanced', 'unfavourable', 'unknown'] as const).find((x) => x === parsed.stance);
  const stance: FindingStance = !hasParty ? 'unknown' : given && given !== 'unknown' ? given : stanceForLabel(policy.label, true);
  return {
    label: policy.label,
    matched: policy.matched,
    clauseText: resolved.text,
    clauseExact: resolved.exact,
    explanation: build.text,
    suggestedRedline: policy.suggestedRedline,
    citations: anchorQuotesToClause(verified, a.registry, resolved.text),
    stance,
  };
}

/** Evaluate one rule against a stored, ingested contract file (retrieval, precedent search, verified citations). */
export async function analyzeContractRuleP7(a: P7Ctx & {
  fileId: string; fileName: string; rule: ReviewRule; fullText: string | null; ctx: P7ReviewContext;
}): Promise<P7RuleResult> {
  const registry = new CitationRegistry();
  const eff = effectiveRule(a.rule, a.ctx.target);
  let chunks = await hybridSearch({ workspaceId: a.workspaceId, query: ruleQuery(eff), fileIds: [a.fileId], k: 8 });
  if (!chunks.length) chunks = await getFileChunks(a.fileId, { limit: 8 });
  const contractItems = chunks.map((c) => registry.addChunk(c));
  const passages = toPassages(contractItems, chunks);
  let precedentItems: CitableItem[] = [];
  const precedentIds = a.ctx.params.precedentFileIds.filter((id) => id !== a.fileId);
  if (precedentIds.length) {
    const prec = await hybridSearch({ workspaceId: a.workspaceId, query: ruleQuery(eff), fileIds: precedentIds, k: 3 }).catch(() => []);
    precedentItems = prec.map((c) => registry.addChunk(c));
  }
  return analyzeCore({ ...a, registry, contractItems, passages, precedentItems, verify: true });
}

/** Paragraph passages of a plain text (about `max` characters each), for documents that are not ingested. */
export function textPassages(text: string, max = 1500): string[] {
  const out: string[] = [];
  let cur = '';
  for (const para of text.replace(/\r\n?/g, '\n').split(/\n{1,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (cur && cur.length + p.length + 1 > max) { out.push(cur); cur = ''; }
    cur = cur ? `${cur}\n${p}` : p;
    while (cur.length > max * 2) { out.push(cur.slice(0, max)); cur = cur.slice(max); }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Evaluate one rule against a document given as text (playbook builder test runs). Citations point at the
 * document's passages (`fileId` may be a placeholder); they are not model-verified.
 */
export async function analyzeTextRuleP7(a: P7Ctx & {
  fileId: string; fileName: string; text: string; rule: ReviewRule; ctx: P7ReviewContext;
}): Promise<P7RuleResult> {
  const registry = new CitationRegistry();
  const eff = effectiveRule(a.rule, a.ctx.target);
  const query = ruleQuery(eff);
  const all = textPassages(a.text);
  const ranked = all.map((t, i) => ({ t, i, s: overlap(query, t) + overlap(eff.title, t) })).sort((x, y) => y.s - x.s || x.i - y.i).slice(0, 8)
    .sort((x, y) => x.i - y.i);
  const contractItems = ranked.map((r) => registry.addTarget({ kind: 'file', fileId: a.fileId, fileName: a.fileName, chunkId: `p${r.i}` }, r.t));
  const passages = contractItems.map((i) => ({ index: i.index, text: i.text }));
  return analyzeCore({ ...a, fullText: a.text, registry, contractItems, passages, precedentItems: [], verify: false });
}

export { MOCK as P7_MOCK };
