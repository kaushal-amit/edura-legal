/**
 * Deterministic text heuristics for contract review: locating clauses in retrieved passages, resolving a
 * model-quoted clause back to the exact document text, and the mock replies (computed from the real text)
 * used when no Anthropic key is configured.
 */
import type { ContractFindingLabel, ContractRiskLevel, ObligationCategory, PlaybookSeverity } from '@edura/shared';
import { overlap, sentenceSpans, terms } from '../citations.js';

export const MOCK = '(mock) ';

export interface ContractRuleLike {
  title: string;
  standardPosition: string;
  fallbackPositions: string[];
  redFlags: string[];
  guidance?: string;
  severity: PlaybookSeverity;
}

/** A passage the model may cite: `index` is the [[c:n]] number. */
export interface IndexedPassage { index: number; text: string; section?: string | null }

/** A candidate clause: an exact substring of one passage. */
export interface ClauseCandidate {
  passageIndex: number;
  text: string;
  /** Heading line just above it (context for scoring), if any. */
  heading: string | null;
  titleScore: number;
  score: number;
  /** Overlap with the standard position or red flags. */
  evidence: number;
}

const HEADING_RE = /^\s*(?:(?:article|section|clause|schedule)\s+)?[\dIVXivx]+(?:\.\d+)*[.)]?\s+[^.;:]{2,80}$|^[A-Z][A-Z\s,&'-]{3,80}$/;

function isHeadingLine(line: string): boolean {
  const t = line.trim();
  if (t.length > 90) return false;
  if (/[.;:]$/.test(t) && !/^\d+(\.\d+)*\.$/.test(t)) {
    // "12. Limitation of Liability." still reads as a heading
    return HEADING_RE.test(t.replace(/\.$/, '')) && t.split(/\s+/).length <= 8;
  }
  return HEADING_RE.test(t) || (t.split(/\s+/).length <= 6 && !/[.;]/.test(t));
}

/** Non-empty lines of `text` with their offsets; long lines are split into sentence groups. */
export function clauseUnits(text: string): { start: number; end: number; heading: boolean }[] {
  const out: { start: number; end: number; heading: boolean }[] = [];
  const re = /[^\n]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let s = m.index; let e = m.index + m[0].length;
    while (s < e && /\s/.test(text[s]!)) s++;
    while (e > s && /\s/.test(text[e - 1]!)) e--;
    if (e - s < 3) continue;
    const line = text.slice(s, e);
    if (line.length <= 900) { out.push({ start: s, end: e, heading: isHeadingLine(line) }); continue; }
    // Very long paragraph: group sentences into ~400-char units so a clause quote stays focused.
    let gs = -1; let ge = -1;
    for (const [a, b] of sentenceSpans(line)) {
      if (gs < 0) { gs = a; ge = b; continue; }
      if (b - gs > 450) { out.push({ start: s + gs, end: s + ge, heading: false }); gs = a; ge = b; } else ge = b;
    }
    if (gs >= 0) out.push({ start: s + gs, end: s + ge, heading: false });
  }
  return out;
}

/** Best-matching clause for a rule among the retrieved passages (exact substrings of those passages). */
export function locateClause(rule: ContractRuleLike, passages: IndexedPassage[]): ClauseCandidate | null {
  const flagText = rule.redFlags.join(' ');
  let best: ClauseCandidate | null = null;
  for (const p of passages) {
    const units = clauseUnits(p.text);
    let lastHeading: string | null = p.section ?? null;
    for (const u of units) {
      const text = p.text.slice(u.start, u.end);
      if (u.heading) { lastHeading = text; continue; }
      const context = `${lastHeading ?? ''} ${text}`;
      const titleScore = Math.max(overlap(rule.title, context), overlap(rule.title, text));
      const evidence = Math.max(overlap(rule.standardPosition, text), flagText ? overlap(flagText, text) : 0);
      const score = 0.6 * titleScore + 0.25 * overlap(rule.standardPosition, text) + 0.15 * (flagText ? overlap(flagText, text) : 0);
      if (!best || score > best.score) best = { passageIndex: p.index, text, heading: lastHeading, titleScore, score, evidence };
    }
  }
  if (!best) return null;
  const titleTerms = new Set(terms(rule.title)).size;
  // Two-word topics need both words; longer ones need two thirds of them, or strong overall similarity.
  const needed = titleTerms <= 2 ? 0.99 : 0.66;
  // Partial topic match backed by the rule's own vocabulary (e.g. "Fees and Payment" for "Payment terms").
  return best.titleScore >= needed || best.score >= 0.5 || (best.titleScore >= 0.5 && best.evidence >= 0.3) ? best : null;
}

/** Leading clause number of a clause ("12.1 ", "(a) "), so a replacement keeps the numbering. */
export function clauseNumber(text: string): string {
  const m = text.match(/^\s*((?:\d+(?:\.\d+)*[.)]?|\([a-z0-9]+\)|[a-z]\))\s+)/i);
  return m ? m[1]! : '';
}

function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : t + '.';
}

function clip(s: string, max = 220): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max).replace(/\s+\S*$/, '') + '…' : t;
}

/** Mock reply for one rule, decided by a keyword heuristic over the actual clause text. */
export function mockRuleFinding(rule: ContractRuleLike, passages: IndexedPassage[]): {
  label: ContractFindingLabel; clauseText: string | null; explanation: string; suggestedRedline: string | null;
} {
  const clause = locateClause(rule, passages);
  if (!clause) {
    return {
      label: 'not_found',
      clauseText: null,
      explanation: `${MOCK}No clause addressing "${rule.title}" was found in the passages retrieved from the contract. The playbook's standard position is: ${sentence(rule.standardPosition)}`,
      suggestedRedline: `${rule.title}. ${sentence(rule.standardPosition)}`,
    };
  }
  const cite = `[[c:${clause.passageIndex}]]`;
  const quoted = `"${clip(clause.text, 260)}"`;
  const flag = rule.redFlags.map((f) => ({ f, o: overlap(f, clause.text) })).sort((a, b) => b.o - a.o)[0];
  const std = overlap(rule.standardPosition, clause.text);
  const fallback = rule.fallbackPositions.map((f) => ({ f, o: overlap(f, clause.text) })).sort((a, b) => b.o - a.o)[0];
  const redline = clauseNumber(clause.text) + sentence(rule.standardPosition);

  if (flag && flag.o >= 0.6) {
    return {
      label: 'deviates',
      clauseText: clause.text,
      explanation: `${MOCK}The contract provides ${quoted} ${cite}. This matches the playbook red flag "${flag.f}", so it deviates from the standard position (${clip(rule.standardPosition, 160)}).`,
      suggestedRedline: redline,
    };
  }
  if (std >= 0.5) {
    return {
      label: 'aligned',
      clauseText: clause.text,
      explanation: `${MOCK}The contract provides ${quoted} ${cite}. This is consistent with the playbook standard position on ${rule.title.toLowerCase()}.`,
      suggestedRedline: null,
    };
  }
  if (fallback && fallback.o >= 0.5) {
    return {
      label: 'needs_review',
      clauseText: clause.text,
      explanation: `${MOCK}The contract provides ${quoted} ${cite}. This falls short of the standard position but resembles the acceptable fallback "${clip(fallback.f, 160)}"; confirm it is acceptable.`,
      suggestedRedline: redline,
    };
  }
  return {
    label: 'needs_review',
    clauseText: clause.text,
    explanation: `${MOCK}The contract addresses ${rule.title.toLowerCase()}: ${quoted} ${cite}. The wording differs from the standard position (${clip(rule.standardPosition, 160)}) and needs a lawyer's review.`,
    suggestedRedline: redline,
  };
}

// ───────────────────────── Exact clause resolution ─────────────────────────

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Find `quote` in `text`: exact, then whitespace/quote-style tolerant. Returns the exact original span. */
export function findExact(text: string, quote: string): { start: number; end: number } | null {
  const q = quote.trim();
  if (!q) return null;
  const i = text.indexOf(q);
  if (i >= 0) return { start: i, end: i + q.length };
  const tokens = q.split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 600) return null;
  const pat = tokens.map((t) => escapeRe(t)
    .replace(/["“”]/g, '["“”]').replace(/['‘’]/g, "['‘’]").replace(/[-–—]/g, '[-–—]')).join('\\s+');
  try {
    const m = new RegExp(pat).exec(text) ?? new RegExp(pat, 'i').exec(text);
    if (m) return { start: m.index, end: m.index + m[0].length };
  } catch { /* invalid pattern: fall through */ }
  return null;
}

/**
 * Map a model-quoted clause to the exact document text. Real models sometimes normalise whitespace or
 * quotes, or paraphrase slightly; the redline and the highlight need the verbatim span.
 */
export function resolveClauseText(quote: string | null, passages: IndexedPassage[], fullText: string | null): {
  text: string | null; exact: boolean; passageIndex: number | null;
} {
  if (!quote || !quote.trim()) return { text: null, exact: false, passageIndex: null };
  const q = quote.replace(/\s?\[\[c:\d+\]\]/g, '').trim();
  const inPassage = (t: string) => passages.find((p) => findExact(p.text, t))?.index ?? null;
  if (fullText) {
    const hit = findExact(fullText, q);
    if (hit) {
      const t = fullText.slice(hit.start, hit.end);
      return { text: t, exact: true, passageIndex: inPassage(t) };
    }
  }
  for (const p of passages) {
    const hit = findExact(p.text, q);
    if (hit) {
      const t = p.text.slice(hit.start, hit.end);
      return { text: t, exact: !fullText || !!findExact(fullText, t), passageIndex: p.index };
    }
  }
  // Paraphrased: take the passage unit that best matches, if it clearly is the same clause.
  let best: { t: string; o: number; idx: number } | null = null;
  for (const p of passages) {
    for (const u of clauseUnits(p.text)) {
      const t = p.text.slice(u.start, u.end);
      const o = Math.min(overlap(q, t), overlap(t, q) + 0.2);
      if (!best || o > best.o) best = { t, o, idx: p.index };
    }
  }
  if (best && best.o >= 0.7) return { text: best.t, exact: !fullText || !!findExact(fullText, best.t), passageIndex: best.idx };
  return { text: q, exact: false, passageIndex: null };
}

// ───────────────────────── Intake detection ─────────────────────────

const TYPE_HINTS: Array<{ type: string; re: RegExp }> = [
  { type: 'NDA', re: /\b(non-?disclosure|confidentiality agreement|mutual nda|\bnda\b)/i },
  { type: 'MSA', re: /\b(master (services|subscription) agreement|software as a service|saas|subscription agreement)\b/i },
  { type: 'DPA', re: /\bdata processing (agreement|addendum)\b/i },
  { type: 'SOW', re: /\bstatement of work\b/i },
  { type: 'Lease', re: /\blease\b/i },
  { type: 'Employment', re: /\bemployment (agreement|contract)\b/i },
  { type: 'License', re: /\blicen[cs]e agreement\b/i },
  { type: 'Supply', re: /\bsupply agreement\b/i },
];

export function detectContractType(text: string): string {
  const head = text.slice(0, 4000);
  for (const h of TYPE_HINTS) if (h.re.test(head)) return h.type;
  return 'General';
}

/** "between Acme Ltd ... and Beta Inc" → the party that is not us (heuristic: the second named party). */
export function detectParties(text: string): string[] {
  const head = text.slice(0, 6000).replace(/\s+/g, ' ');
  const m = head.match(/\bbetween\s+(.{2,120}?)\s*(?:\(|,)?.{0,80}?\band\s+(.{2,120}?)\s*(?:\(|,|\.|;)/i);
  const clean = (s: string) => s.replace(/^(?:\(\d\)|\d\.)\s*/, '').replace(/["“”]/g, '').replace(/\s+(?:a|an)\s+(?:company|corporation|limited).*$/i, '').trim();
  if (m) return [clean(m[1]!), clean(m[2]!)].filter((x) => x.length >= 2 && x.length <= 120);
  return [];
}

export function mockIntake(a: { fileName: string; text: string; playbooks: { id: string; name: string; contractType: string }[] }): {
  title: string; counterparty: string; contractType: string; playbookId: string | null;
} {
  const firstLine = a.text.split('\n').map((l) => l.trim()).find((l) => l.length >= 4 && l.length <= 140 && /[a-z]/i.test(l));
  const title = (firstLine ?? a.fileName.replace(/\.[a-z0-9]+$/i, '')).replace(/\s+/g, ' ').slice(0, 200);
  const contractType = detectContractType(a.text);
  const parties = detectParties(a.text);
  const counterparty = parties[1] ?? parties[0] ?? '';
  const pb = a.playbooks.find((p) => p.contractType.toLowerCase() === contractType.toLowerCase())
    ?? a.playbooks.find((p) => p.name.toLowerCase().includes(contractType.toLowerCase()));
  return { title, counterparty, contractType, playbookId: pb?.id ?? null };
}

// ───────────────────────── Obligations ─────────────────────────

const CATEGORY_HINTS: Array<{ c: ObligationCategory; re: RegExp }> = [
  { c: 'payment', re: /\b(pay|fees?|invoice|price|charges?)\b/i },
  { c: 'confidentiality', re: /\b(confidential|non-disclosure|disclose)\b/i },
  { c: 'insurance', re: /\binsurance\b/i },
  { c: 'reporting', re: /\b(report|audit|records?)\b/i },
  { c: 'notice', re: /\b(notify|notice|inform)\b/i },
  { c: 'termination', re: /\b(terminat|return or destroy|on expiry)\w*/i },
  { c: 'compliance', re: /\b(comply|compliance|law|regulation|data protection|security)\b/i },
  { c: 'delivery', re: /\b(deliver|provide|perform|make available|support)\w*/i },
];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export function obligationDate(s: string): string | null {
  const iso = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return iso[0];
  const md = s.match(/\b([A-Z][a-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/);
  const dm = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Z][a-z]+),?\s+(\d{4})\b/);
  const pick = (d: string, m: string, y: string) => {
    const i = MONTHS.indexOf(m.toLowerCase());
    return i >= 0 ? `${y}-${String(i + 1).padStart(2, '0')}-${d.padStart(2, '0')}` : null;
  };
  return (md && pick(md[2]!, md[1]!, md[3]!)) || (dm && pick(dm[1]!, dm[2]!, dm[3]!)) || null;
}

export function obligationTiming(s: string): string {
  const m = s.match(/\b(within|no later than|at least|not less than|on or before|prior to|before|after|annually|monthly|quarterly|promptly|without undue delay)\b[^.;,]{0,60}/i);
  return m ? m[0].trim() : '';
}

/** Mock obligations: "X shall/must/will …" sentences from the actual passages. */
export function mockObligations(passages: IndexedPassage[], parties: string[]): Array<{
  party: string; description: string; category: ObligationCategory; dueDate: string | null; timing: string;
}> {
  const out: Array<{ party: string; description: string; category: ObligationCategory; dueDate: string | null; timing: string }> = [];
  const seen = new Set<string>();
  const roleRe = /\b(?:the\s+)?(Customer|Supplier|Provider|Vendor|Recipient|Discloser|Disclosing Party|Receiving Party|Licensee|Licensor|Client|Company|Contractor|Each party|Either party|Both parties)\b/i;
  for (const p of passages) {
    for (const [s, e] of sentenceSpans(p.text)) {
      const sent = p.text.slice(s, e).replace(/\s+/g, ' ').trim();
      if (sent.length < 25 || !/\b(shall|must|will|agrees to|undertakes to)\b/i.test(sent) || /\bshall not be (liable|responsible)\b/i.test(sent)) continue;
      const key = sent.slice(0, 80).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const role = sent.match(roleRe)?.[1];
      const named = parties.find((x) => x && sent.toLowerCase().includes(x.toLowerCase()));
      const party = role ? role.replace(/\b\w/g, (c) => c.toUpperCase()) : named ?? 'Both parties';
      const category = CATEGORY_HINTS.find((h) => h.re.test(sent))?.c ?? 'other';
      out.push({
        party, category, dueDate: obligationDate(sent), timing: obligationTiming(sent),
        description: `${MOCK}${clip(sent, 280)} [[c:${p.index}]]`,
      });
      if (out.length >= 30) return out;
    }
  }
  return out;
}

// ───────────────────────── Playbook generation ─────────────────────────

const HIGH_TOPICS = /liabilit|indemn|data|confidential|intellectual|terminat|exclusiv/i;

/** Mock playbook: one rule per headed clause of the gold-standard contract. */
export function mockPlaybookFromText(fileName: string, text: string): {
  name: string; description: string; contractType: string; partySide: string;
  rules: Array<{ title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string; severity: PlaybookSeverity }>;
} {
  const units = clauseUnits(text);
  const rules: Array<{ title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string; severity: PlaybookSeverity }> = [];
  const used = new Set<string>();
  for (let i = 0; i < units.length && rules.length < 12; i++) {
    const u = units[i]!;
    if (!u.heading) continue;
    const title = text.slice(u.start, u.end).replace(/^\s*(?:(?:article|section|clause)\s+)?[\dIVXivx]+(?:\.\d+)*[.)]?\s*/i, '').replace(/[.:]$/, '').trim();
    const body = units.slice(i + 1).find((x) => !x.heading);
    if (!title || !body || used.has(title.toLowerCase()) || /^(definitions?|parties|recitals?|background|signatures?|schedule)/i.test(title)) continue;
    used.add(title.toLowerCase());
    const std = text.slice(body.start, body.end).replace(/^\s*\d+(?:\.\d+)*[.)]?\s+/, '').replace(/\s+/g, ' ').trim();
    rules.push({
      title: title.length > 3 && title === title.toUpperCase() ? title.toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : title,
      standardPosition: clip(std, 600),
      fallbackPositions: [],
      redFlags: [`${title.toLowerCase()} removed or materially narrowed`],
      guidance: `${MOCK}Derived from the gold-standard wording of "${title}" in ${fileName}. Compare counterparty drafts against it.`,
      severity: HIGH_TOPICS.test(title) ? 'high' : 'medium',
    });
  }
  const contractType = detectContractType(text);
  return {
    name: `${fileName.replace(/\.[a-z0-9]+$/i, '')} playbook`,
    description: `${MOCK}Generated from the gold-standard contract ${fileName}.`,
    contractType,
    partySide: '',
    rules,
  };
}

// ───────────────────────── Summary ─────────────────────────

const SEV_RANK: Record<PlaybookSeverity, number> = { high: 3, medium: 2, low: 1 };
const LABEL_RANK: Record<ContractFindingLabel, number> = { deviates: 3, not_found: 2, needs_review: 1, aligned: 0 };

export interface SummaryFindingInput {
  ruleTitle: string;
  severity: PlaybookSeverity;
  label: ContractFindingLabel | null;
  explanation: string;
  /** Marker indices (in the summary registry) of this finding's sources. */
  cites: number[];
}

export function riskLevelFor(findings: SummaryFindingInput[]): ContractRiskLevel {
  const dev = findings.filter((f) => f.label === 'deviates');
  if (dev.some((f) => f.severity === 'high') || dev.length >= 3) return 'high';
  if (dev.length || findings.some((f) => f.severity === 'high' && (f.label === 'not_found' || f.label === 'needs_review'))) return 'medium';
  return 'low';
}

export function mockSummary(contractTitle: string, findings: SummaryFindingInput[]): {
  riskLevel: ContractRiskLevel; overview: string; topIssues: { title: string; detail: string }[]; negotiationStrategy: string;
} {
  const issues = findings.filter((f) => f.label && f.label !== 'aligned')
    .sort((a, b) => LABEL_RANK[b.label!] - LABEL_RANK[a.label!] || SEV_RANK[b.severity] - SEV_RANK[a.severity]);
  const count = (l: ContractFindingLabel) => findings.filter((f) => f.label === l).length;
  const risk = riskLevelFor(findings);
  const word: Record<ContractFindingLabel, string> = { deviates: 'deviates from the playbook', not_found: 'is missing', needs_review: 'needs review', aligned: 'is aligned' };
  return {
    riskLevel: risk,
    overview: `${MOCK}${contractTitle} was reviewed against ${findings.length} playbook rules: ${count('aligned')} aligned, ${count('needs_review')} need review, ${count('deviates')} deviate and ${count('not_found')} were not found. Overall risk is ${risk}.`,
    topIssues: issues.slice(0, 5).map((f) => ({
      title: f.ruleTitle,
      detail: `${MOCK}The ${f.ruleTitle.toLowerCase()} position ${word[f.label!]} (${f.severity} severity).${f.cites.length ? ` [[c:${f.cites[0]}]]` : ''}`,
    })),
    negotiationStrategy: issues.length
      ? `${MOCK}Lead with the ${issues.filter((f) => f.severity === 'high').length || 'key'} high-severity point(s): ${issues.slice(0, 3).map((f) => f.ruleTitle).join(', ')}. Offer the playbook fallback positions on medium and low items to trade for movement on the high-severity issues.`
      : `${MOCK}No material deviations. Confirm the aligned positions and proceed to signature.`,
  };
}
