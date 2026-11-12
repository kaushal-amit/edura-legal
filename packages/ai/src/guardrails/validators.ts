// Phase 11 — B5: guardrail validators. Each one checks an agent / workflow step output and returns pass or fail with a
// short, PII-free explanation (counts and headings, never the matched personal data). The model-backed checks
// (unsupported citations, LLM judge) get their model call through the context so they can be tested without one.
import type { GuardrailCheckResult, GuardrailValidator } from '@edura/shared';
import { sentenceSpans, stripMarkers } from '../citations.js';
import { scanText } from '../security/dlp.js';
import { templateSections } from '../agent-builder/template.js';

export interface DlpRules { detectors: string[]; customPatterns: { name: string; pattern: string }[]; allowList: string[] }

export interface ValidatorContext {
  /** The output under test (with [[c:N]] citation markers). */
  text: string;
  /** The agent's output template (required sections "fromTemplate"). */
  template?: string | null;
  /** The workspace DLP rules when a policy is active (else the validator's own / default detectors). */
  dlp?: DlpRules | null;
  /** Citation verifier: how many cited statements are unsupported / partly supported. */
  verify?: (text: string) => Promise<{ total: number; unsupported: string[]; partial: string[] }>;
  /** Fast-tier judge: a 1-5 score against the criteria. */
  judge?: (criteria: string, text: string) => Promise<{ score: number; reasoning: string }>;
}

export const DEFAULT_PII_DETECTORS = ['email', 'phone', 'card', 'iban', 'us_ssn', 'uk_ni', 'passport'];
const MAX_SCAN_CHARS = 200_000;
const MARKER_ONLY_RE = /^(?:\s*\[\[c:\d+\]\])+\s*[.;,]?\s*$/;
const MARKER_RE = /\[\[c:\d+\]\]/;
const NOT_FOUND_RE = /\b(not found|nothing\b.{0,60}\bfound|no\b.{0,60}\b(was|were) found|not (addressed|covered|mentioned|stated) in)\b/i;

const clip = (s: string, n = 160) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const words = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

/** Plain text of a markdown line without list bullets, emphasis and link syntax (markers kept). */
function plainLine(line: string): string {
  return line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim();
}

/**
 * The statements of an output that should carry a citation: sentences of six words or more, outside headings, tables
 * and code, that are not questions or "nothing found" notes. A citation marker right after a sentence belongs to it.
 */
export function factualStatements(text: string): { sentence: string; cited: boolean }[] {
  const out: { sentence: string; cited: boolean }[] = [];
  let inCode = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const line = plainLine(raw);
    if (!line || /^#{1,6}\s/.test(line) || /^\|/.test(line) || /^[-=_*]{3,}$/.test(line) || /^>\s?/.test(raw.trim())) continue;
    const spans = sentenceSpans(line);
    for (const [s, e] of spans) {
      const sentence = line.slice(s, e);
      if (MARKER_ONLY_RE.test(sentence)) {
        const prev = out[out.length - 1];
        if (prev) prev.cited = true;
        continue;
      }
      const plain = stripMarkers(sentence);
      if (words(plain) < 6 || /\?\s*$/.test(plain) || NOT_FOUND_RE.test(plain) || /:\s*$/.test(plain)) continue;
      out.push({ sentence: plain, cited: MARKER_RE.test(sentence) });
    }
  }
  return out;
}

/** Headings of the output (markdown headings and whole-line bold labels), normalised for comparison. */
function headingsOf(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (h) { out.push(norm(h[1]!)); continue; }
    const b = line.match(/^\s*\*\*(.+?)\*\*:?\s*$/);
    if (b) out.push(norm(b[1]!));
  }
  return out;
}
const norm = (s: string) => s.toLowerCase().replace(/[*_`#:]/g, '').replace(/^\d+(\.\d+)*[.)]?\s+/, '').replace(/\s+/g, ' ').trim();

/** Compiles a banned-phrase pattern (case-insensitive); null when invalid, too long or matching the empty string. */
export function compileBannedPattern(pattern: string): RegExp | null {
  if (!pattern || pattern.length > 300) return null;
  try {
    const re = new RegExp(pattern, 'iu');
    if (re.test('')) return null;
    return re;
  } catch {
    return null;
  }
}

function result(v: GuardrailValidator, status: GuardrailCheckResult['status'], message: string, extra: Partial<GuardrailCheckResult> = {}): GuardrailCheckResult {
  return { validatorId: v.id, kind: v.kind, policy: v.policy, status, message, ...extra };
}

/** Runs one validator. Never throws: an internal failure is reported as status 'error' (which never blocks). */
export async function runValidator(v: GuardrailValidator, ctx: ValidatorContext): Promise<GuardrailCheckResult> {
  try {
    return await runValidatorInner(v, ctx);
  } catch (err) {
    return result(v, 'error', `The check could not run: ${clip(err instanceof Error ? err.message : String(err), 200)}`);
  }
}

async function runValidatorInner(v: GuardrailValidator, ctx: ValidatorContext): Promise<GuardrailCheckResult> {
  const text = ctx.text.slice(0, MAX_SCAN_CHARS);
  switch (v.kind) {
    case 'citation_coverage': {
      const st = factualStatements(text);
      if (!st.length) return result(v, 'pass', 'No factual statements to cite', { metric: 1 });
      const cited = st.filter((s) => s.cited).length;
      const ratio = cited / st.length;
      const pct = Math.round(ratio * 100);
      const uncited = st.filter((s) => !s.cited).slice(0, 5).map((s) => clip(s.sentence));
      return ratio >= v.threshold
        ? result(v, 'pass', `${pct}% of ${st.length} statements cited (threshold ${Math.round(v.threshold * 100)}%)`, { metric: ratio })
        : result(v, 'fail', `Only ${pct}% of ${st.length} statements are cited (threshold ${Math.round(v.threshold * 100)}%)`, { metric: ratio, details: uncited });
    }
    case 'unsupported_citations': {
      if (!MARKER_RE.test(text)) return result(v, 'pass', 'No citations to verify', { metric: 0 });
      if (!ctx.verify) return result(v, 'skipped', 'Citation verification is not available here');
      const r = await ctx.verify(text);
      const bad = v.countPartial ? [...r.unsupported, ...r.partial] : r.unsupported;
      return bad.length <= v.maxUnsupported
        ? result(v, 'pass', `${r.total} citations checked; ${bad.length} not supported`, { metric: bad.length })
        : result(v, 'fail', `${bad.length} of ${r.total} cited statements are not supported by their source`, { metric: bad.length, details: bad.slice(0, 5).map((s) => clip(s)) });
    }
    case 'pii': {
      const rules: DlpRules = v.detectors.length
        ? { detectors: v.detectors, customPatterns: [], allowList: ctx.dlp?.allowList ?? [] }
        : ctx.dlp ?? { detectors: DEFAULT_PII_DETECTORS, customPatterns: [], allowList: [] };
      const matches = scanText(stripMarkers(text), rules);
      if (!matches.length) return result(v, 'pass', 'No personal data found', { metric: 0 });
      const counts = new Map<string, number>();
      for (const m of matches) counts.set(m.detector, (counts.get(m.detector) ?? 0) + 1);
      // Counts per detector only: the matched values never leave this function.
      const details = [...counts].map(([d, n]) => `${d.replace(/^custom:/, '')}: ${n}`);
      return result(v, 'fail', `${matches.length} item${matches.length === 1 ? '' : 's'} of personal data found`, { metric: matches.length, details });
    }
    case 'required_sections': {
      const wanted = new Map<string, string>();
      for (const s of v.sections) wanted.set(norm(s), s);
      if (v.fromTemplate && ctx.template?.trim()) for (const s of templateSections(ctx.template)) wanted.set(norm(s.title), s.title);
      if (!wanted.size) return result(v, 'pass', 'No sections required', { metric: 0 });
      const have = headingsOf(text);
      const missing = [...wanted].filter(([k]) => !have.some((h) => h === k || h.includes(k))).map(([, label]) => label);
      return missing.length
        ? result(v, 'fail', `${missing.length} of ${wanted.size} required sections missing`, { metric: wanted.size - missing.length, details: missing })
        : result(v, 'pass', `All ${wanted.size} required sections present`, { metric: wanted.size });
    }
    case 'length': {
      const n = words(stripMarkers(text));
      if (v.minWords !== undefined && n < v.minWords) return result(v, 'fail', `${n} words; at least ${v.minWords} required`, { metric: n });
      if (v.maxWords !== undefined && n > v.maxWords) return result(v, 'fail', `${n} words; at most ${v.maxWords} allowed`, { metric: n });
      return result(v, 'pass', `${n} words`, { metric: n });
    }
    case 'banned_phrases': {
      const lower = text.toLowerCase();
      const hits: string[] = [];
      for (const p of v.phrases) if (lower.includes(p.toLowerCase())) hits.push(`“${p}”`);
      for (const p of v.patterns) {
        const re = compileBannedPattern(p);
        if (re && re.test(text)) hits.push(`/${p}/`);
      }
      return hits.length
        ? result(v, 'fail', `${hits.length} banned phrase${hits.length === 1 ? '' : 's'} used`, { metric: hits.length, details: hits.slice(0, 10) })
        : result(v, 'pass', 'No banned phrases', { metric: 0 });
    }
    case 'llm_judge': {
      if (!ctx.judge) return result(v, 'skipped', 'The judge is not available here');
      const r = await ctx.judge(v.criteria, text);
      const score = Math.max(1, Math.min(5, Math.round(r.score)));
      return score >= v.minScore
        ? result(v, 'pass', `Judge score ${score}/5 (minimum ${v.minScore})`, { metric: score, details: r.reasoning ? [clip(r.reasoning, 300)] : undefined })
        : result(v, 'fail', `Judge score ${score}/5 is below the minimum of ${v.minScore}`, { metric: score, details: r.reasoning ? [clip(r.reasoning, 300)] : undefined });
    }
  }
}
