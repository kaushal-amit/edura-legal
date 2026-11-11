/**
 * Phase 7 — D4: the review memo. A .docx that summarises each rule's classification, where the clause sits on
 * the playbook's ladder of positions, the suggested (or accepted) redline and the reviewer's decision, with every
 * source citation as a footnote and in a closing "Sources" list (the existing markdown → docx helper).
 */
import {
  matchedPositionLabel,
  type Citation, type ContractFindingLabel, type ContractFindingStatus, type MatchedPosition, type PlaybookSeverity,
  type ReviewMode, type ReviewParams, type RuleTarget,
} from '@edura/shared';
import { markdownToDocx } from '../docx.js';

export interface MemoFinding {
  ruleTitle: string;
  severity: PlaybookSeverity;
  label: ContractFindingLabel | null;
  status: ContractFindingStatus;
  matched: MatchedPosition | null;
  target: RuleTarget | null;
  clauseText: string | null;
  explanation: string | null;
  suggestedRedline: string | null;
  citations: Citation[];
  error: string | null;
}

export interface MemoInput {
  title: string;
  counterparty: string;
  playbookName: string | null;
  versionNumber: number;
  params: ReviewParams;
  mode: ReviewMode;
  riskLevel: string | null;
  summary: string | null;
  summaryCitations: Citation[];
  findings: MemoFinding[];
  preparedBy: string;
  date?: Date;
}

const LABELS: Record<ContractFindingLabel, string> = {
  aligned: 'Aligned', needs_review: 'Needs review', deviates: 'Deviates', not_found: 'Not found',
};

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const quote = (s: string) => s.trim().split(/\r?\n/).map((l) => `> ${l}`).join('\n');

/** Renumbers each block's [[c:n]] markers into one memo-wide numbering. */
class Renumber {
  readonly all: Citation[] = [];
  private byKey = new Map<string, number>();
  take(text: string, citations: Citation[]): string {
    const local = new Map(citations.map((c) => [c.index, c]));
    return text.replace(/\[\[c:(\d+)\]\]/g, (_m, n: string) => {
      const c = local.get(Number(n));
      if (!c) return '';
      const t = c.target;
      const key = `${t.kind === 'file' ? `${t.fileId}:${t.chunkId}` : `${t.sourceId}:${t.snippetId}`}|${c.quote}`;
      let idx = this.byKey.get(key);
      if (!idx) {
        idx = this.all.length + 1;
        this.byKey.set(key, idx);
        this.all.push({ ...c, index: idx });
      }
      return `[[c:${idx}]]`;
    });
  }
}

function decision(f: MemoFinding): string {
  if (f.status === 'accepted') return 'Redline accepted';
  if (f.status === 'rejected') return 'Redline rejected';
  if (f.status === 'error') return 'Not reviewed (error)';
  if (f.status === 'pending' || f.status === 'running') return 'Review in progress';
  return f.suggestedRedline ? 'Open' : 'No change needed';
}

/** The memo as markdown with memo-wide citation numbers. */
export function reviewMemoMarkdown(a: MemoInput): { markdown: string; citations: Citation[] } {
  const r = new Renumber();
  const p = a.params;
  const date = (a.date ?? new Date()).toISOString().slice(0, 10);
  const counts = new Map<string, number>();
  for (const f of a.findings) counts.set(f.label ?? 'none', (counts.get(f.label ?? 'none') ?? 0) + 1);
  const lines: string[] = [
    `| | |`, `|---|---|`,
    `| Contract | ${esc(a.title)} (version ${a.versionNumber}) |`,
    a.counterparty ? `| Counterparty | ${esc(a.counterparty)} |` : '',
    `| Playbook | ${esc(a.playbookName ?? '(none)')} |`,
    `| We act for | ${esc(p.party || 'Not stated')} |`,
    `| Paper | ${p.paper === 'ours' ? 'Our form' : p.paper === 'theirs' ? "Counterparty's paper" : 'Not stated'} |`,
    `| Negotiation round | ${p.round} |`,
    `| Strictness | ${p.strictness[0]!.toUpperCase()}${p.strictness.slice(1)} |`,
    `| Review mode | ${a.mode === 'redline_only' ? 'Redline only (negotiated draft)' : 'Full review'} |`,
    a.riskLevel ? `| Overall risk | ${a.riskLevel[0]!.toUpperCase()}${a.riskLevel.slice(1)} |` : '',
    `| Prepared | ${date} by ${esc(a.preparedBy)} |`,
  ].filter(Boolean);
  const md: string[] = ['## Review details', '', ...lines, ''];
  md.push('## Results at a glance', '', '| Rule | Severity | Classification | Position | Decision |', '|---|---|---|---|---|');
  a.findings.forEach((f, i) => {
    md.push(`| ${i + 1}. ${esc(f.ruleTitle)} | ${f.severity} | ${f.label ? LABELS[f.label] : '—'} | ${esc(matchedPositionLabel(f.matched))} | ${decision(f)} |`);
  });
  md.push('', `Aligned: ${counts.get('aligned') ?? 0} · Needs review: ${counts.get('needs_review') ?? 0} · Deviates: ${counts.get('deviates') ?? 0} · Not found: ${counts.get('not_found') ?? 0}`, '');
  if (a.summary?.trim()) {
    md.push('## Executive summary', '', r.take(a.summary.replace(/^###\s/gm, '#### '), a.summaryCitations), '');
  }
  md.push('## Rule by rule', '');
  a.findings.forEach((f, i) => {
    md.push(`### ${i + 1}. ${f.ruleTitle}`, '');
    md.push(`**Classification:** ${f.label ? LABELS[f.label] : 'Not classified'} (${f.severity} severity). **Position:** ${matchedPositionLabel(f.matched)}.`, '');
    if (f.target && f.target.kind !== 'standard') {
      md.push(`*Re-assessed against ${f.target.kind === 'fallback' ? `fallback ${(f.target.fallbackIndex ?? 0) + 1}` : 'a custom position'}: ${f.target.text.replace(/\s+/g, ' ').trim()}*`, '');
    }
    if (f.error) { md.push(`Not reviewed: ${f.error}`, ''); return; }
    md.push('**Clause in the contract:**', '', f.clauseText ? quote(f.clauseText) : 'The contract does not address this topic.', '');
    if (f.explanation?.trim()) md.push('**Assessment:** ' + r.take(f.explanation.trim(), f.citations), '');
    if (f.suggestedRedline?.trim()) {
      md.push(`**${f.status === 'accepted' ? 'Agreed redline' : f.clauseText ? 'Suggested redline' : 'Suggested new clause'}:**`, '', quote(f.suggestedRedline), '');
    }
    md.push(`**Decision:** ${decision(f)}.`, '');
  });
  return { markdown: md.join('\n'), citations: r.all };
}

/** The memo .docx (footnoted citations and a Sources list). */
export async function buildReviewMemoDocx(a: MemoInput): Promise<{ buffer: Buffer; markdown: string; citations: Citation[] }> {
  const { markdown, citations } = reviewMemoMarkdown(a);
  const buffer = await markdownToDocx({ title: `Review memo: ${a.title}`, markdown, citations, includeCitations: true });
  return { buffer, markdown, citations };
}

export type { ReviewMode };
