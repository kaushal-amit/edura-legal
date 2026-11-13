/**
 * Phase 14 — P3: citation extraction beyond US reporters, normalised and deduplicated.
 *
 * - UK neutral citations: "[2023] UKSC 12", "[2020] EWCA Civ 1234", "[2018] EWHC 123 (Ch)" (QB, KB, Comm, TCC, …).
 * - UK law reports: "[2020] 1 WLR 123", "[1998] AC 1", "[2004] 2 All ER 1", "(1854) 9 Exch 341", "(1868) LR 3 HL 330".
 * - EU: CJEU / General Court case numbers ("C-131/12", "T-201/04", "Case 26/62"), ECLI ("ECLI:EU:C:2014:317",
 *   or "EU:C:2014:317" as EUR-Lex writes it), and European Court Reports ("[1964] ECR 585").
 * - US: federal, regional and state reporters (extract.ts).
 * Parallel citations of one decision ("[2015] UKSC 11, [2016] AC 1172"; "347 U.S. 483, 74 S. Ct. 686";
 * "C-131/12, EU:C:2014:317") are grouped, and repeated citations are counted once per decision.
 */
import type { CiteJurisdiction } from '@edura/shared';
import { caseNameBefore, extractCaseCitations } from './extract.js';

export type CitationKind = 'us_reporter' | 'uk_neutral' | 'uk_report' | 'eu_case' | 'ecli' | 'eu_report';

export interface FoundCitation {
  jurisdiction: CiteJurisdiction;
  kind: CitationKind;
  /** As written, without pinpoint or parenthetical. */
  text: string;
  normalized: string;
  start: number;
  end: number;
  /** End of the citation including a pinpoint ("at [45]", ", 580") and a trailing parenthetical. */
  fullEnd: number;
  caseName: string | null;
  year: string | null;
  pin: string | null;
}

export interface CitationGroup {
  /** The first citation of the decision in the text (its normalized form is the group key). */
  primary: FoundCitation;
  /** Normalized parallel citations of the same decision (excluding the primary). */
  parallel: string[];
  /** Every occurrence (primary and parallels, every repetition), in text order. */
  occurrences: FoundCitation[];
  /** Times the decision is cited (a run of parallel citations counts once). */
  mentions: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ───────────────────────── UK neutral citations ─────────────────────────

const UK_COURTS = ['UKSC', 'UKPC', 'UKHL', 'UKUT', 'UKFTT', 'UKEAT', 'UKIAT', 'EWCA', 'EWHC', 'EWCOP', 'EWFC', 'EWMC', 'EWCC', 'CSIH', 'CSOH', 'HCJAC', 'NICA', 'NIQB', 'NIKB', 'NICh', 'NIFam'];
const UK_DIVISIONS = ['Ch', 'QB', 'KB', 'Comm', 'TCC', 'Admin', 'Fam', 'Pat', 'IPEC', 'Admlty', 'Costs', 'Mercantile', 'SCCO', 'IAC', 'LC', 'AAC', 'TC', 'GRC', 'B'];
const DIVISION_CANON = new Map(UK_DIVISIONS.map((d) => [d.toLowerCase(), d]));
const COURT_CANON = new Map(UK_COURTS.map((c) => [c.toLowerCase(), c]));

const PARA_PIN = String.raw`(?:\s*,?\s*(?:at\s+)?(?:paras?\.?\s*)?\[\d{1,4}\](?:\s*[-–]\s*\[\d{1,4}\])?)`;
const NEUTRAL_RE = new RegExp(
  String.raw`\[(\d{4})\]\s+(${UK_COURTS.join('|')})\s+(?:(Civ|Crim)\s+)?(\d{1,5})(?:\s*\((${UK_DIVISIONS.join('|')})\))?(?![\w/])(${PARA_PIN})?`,
  'gi',
);

// ───────────────────────── UK law reports ─────────────────────────

/** Canonical report abbreviations, longest first when matched. Square-bracket (year as volume) series. */
const UK_REPORTS = [
  'AC', 'QB', 'KB', 'Ch', 'Fam', 'WLR', 'All ER', 'All ER (Comm)', 'All ER (D)', 'All ER (EC)', "Lloyd's Rep", "Lloyd's Rep IR", "Lloyd's Rep PN",
  "Lloyd's Rep Med", 'Bus LR', 'BCLC', 'BCC', 'ICR', 'IRLR', 'Cr App R', 'Cr App R (S)', 'EMLR', 'FSR', 'RPC', 'Costs LR', 'BLR', 'Con LR',
  'EGLR', 'P & CR', 'HLR', 'FLR', 'Fam Law', 'Med LR', 'PNLR', 'Env LR', 'STC', 'UKHRR', 'CLC', 'TLR', 'LGR', 'Lloyd\'s Rep Bank', 'SLT', 'NI', 'IR',
];
/** Round-bracket series (the year is not the volume): mostly nominate and 19th-century reports. */
const UK_OLD_REPORTS = [
  'Exch', 'Ex', 'Ex D', 'Ch D', 'QBD', 'App Cas', 'HL Cas', 'CPD', 'PD', 'M & W', 'B & Ald', 'B & C', 'E & B', 'H & N', 'CB', 'CB (NS)', 'Bing',
  'Bing NC', 'Taunt', 'Cl & F', 'ER', 'LT', 'TLR', 'Cr App R', 'Cr App R (S)', 'P & CR', 'HLR', 'Ll L Rep', 'Moo PC', 'Beav', 'Ves', 'Hare',
  'De G M & G', 'Mac & G', 'Burr', 'Doug', 'East', 'Camp', 'Stark', 'Term Rep', 'LJ Ch', 'LJ QB', 'LJKB', 'KB', 'QB', 'Ch', 'AC', 'BCLC', 'EG',
];
const LR_SERIES = ['HL', 'QB', 'Ch', 'Ex', 'CP', 'Eq', 'PC', 'Ch App', 'Sc & Div', 'P & D', 'Ad & Ecc', 'CCR'];

/** "WLR" ≈ "W.L.R.", "All ER" ≈ "All E.R.", "Lloyd's Rep" ≈ "Lloyd’s Rep." */
function reportPattern(r: string): string {
  return r.split(/\s+/).map((tok) => {
    if (/^\(.*\)$/.test(tok)) return escapeRe(tok);
    if (tok === '&') return '&';
    if (/^[A-Z]{2,}$/.test(tok)) return tok.split('').map((ch) => `${ch}\\.?`).join('');
    return escapeRe(tok).replace(/'/g, "['’]") + '\\.?';
  }).join('\\s*');
}
const byLength = (list: string[]) => [...new Set(list)].sort((a, b) => b.length - a.length);
const squash = (s: string) => s.replace(/[\s.]+/g, '').replace(/’/g, "'").toLowerCase();
const UK_REPORT_CANON = new Map([...UK_REPORTS, ...UK_OLD_REPORTS, ...LR_SERIES].map((r) => [squash(r), r]));
const canonReport = (written: string) => UK_REPORT_CANON.get(squash(written)) ?? written.replace(/\s+/g, ' ').trim();

const PAGE_PIN = String.raw`(?:\s*(?:,\s*|\s+at\s+)\d{1,5}(?:\s*[-–]\s*\d{1,5})?(?![\w\]])(?!\s+[A-Z][A-Za-z]))`;
const SQUARE_REPORT_RE = new RegExp(
  String.raw`\[(\d{4})\]\s+(?:(\d{1,2})\s+)?(${byLength(UK_REPORTS).map(reportPattern).join('|')})\s+(\d{1,5})(?![\w/])(${PAGE_PIN})?`,
  'g',
);
const ROUND_REPORT_RE = new RegExp(
  String.raw`\((1[5-9]\d{2}|20\d{2})\)\s+(\d{1,3})\s+(${byLength(UK_OLD_REPORTS).map(reportPattern).join('|')})\s+(\d{1,5})(?![\w/])(${PAGE_PIN})?`,
  'g',
);
const LR_RE = new RegExp(
  String.raw`\((1[89]\d{2})\)\s+L\.?\s?R\.?\s+(\d{1,2})\s+(${byLength(LR_SERIES).map(reportPattern).join('|')})\s+(\d{1,5})(?![\w/])(${PAGE_PIN})?`,
  'g',
);

// ───────────────────────── EU ─────────────────────────

const DASH = '[-‐‑‒–—]';
const EU_CASE_RE = new RegExp(String.raw`(?<![\w/])([CT])\s?${DASH}\s?(\d{1,4})\s?\/\s?(\d{2})(?:\s+(P))?(?![\w/])`, 'g');
const EU_OLD_CASE_RE = /\b(Cases?)\s+(\d{1,4})\/(\d{2})(?![\w/])/g;
const ECLI_RE = /(?<![\w:])(?:ECLI:)?EU:([CTF]):(\d{4}):(\d{1,5})(?![\w:])/g;
const ECR_RE = new RegExp(String.raw`\[(\d{4})\]\s+(?:E\.?C\.?R\.?|ECR)\s+((?:I{1,2}\s?${DASH}\s?)?\d{1,5})(?![\w/])`, 'g');

// ───────────────────────── Case names ─────────────────────────

const UK_NAME_TOKEN = String.raw`(?:R\s*\([^()]{1,80}\)|\([^()]{1,60}\)|[A-Z0-9&][\w.'’&,-]*|of|the|and|for|in|on|de|du|von|plc|ex|parte|v\.?)`;
const UK_NAME_BEFORE = new RegExp(String.raw`((?:Re\s+|In re\s+|R\s+v\s+|R\s*\([^()]{1,80}\)\s+v\s+)?${UK_NAME_TOKEN}(?:\s+${UK_NAME_TOKEN}){0,16})\s*,?\s*$`);
const SIGNAL_WORDS = /^(?:(?:See|see|Cf\.?|cf\.?|But|but|Also|also|In|in|Following|following|Under|under|Applying|applying|per|Per|and|And|e\.g\.,?)\s+)+/;

/** The case name right before a UK or EU citation ("Hadley v Baxendale", "R (Miller) v Secretary of State …"). */
function nameBefore(text: string, start: number): string | null {
  // A leading signal word ("In Hadley v Baxendale", "See …") is not part of the name; "In re X" is.
  const us = caseNameBefore(text, start)?.replace(/^(?:(?:see|cf\.?|but|also|in|following|under|applying|per|and|e\.g\.,?)\s+(?!re\b))+/i, '');
  if (us) return us;
  const window = text.slice(Math.max(0, start - 220), start);
  // Stop at the previous sentence end or semicolon (abbreviations such as "v." and "Ltd." do not end a name).
  let cut = 0;
  for (const m of window.matchAll(/([\w'’]*)([.;:!?])["'”’)]*\s+(?=[A-Z(\["“])/g)) {
    const word = (m[1] ?? '').toLowerCase();
    if (m[2] === '.' && /^(v|ltd|co|inc|plc|corp|no|st|dr|mr|mrs|ms|bros|re|ex|ch|j|lj|hl)$/.test(word)) continue;
    cut = m.index! + m[0].length;
  }
  const seg = window.slice(cut).replace(/^[\s"“(]+/, '');
  if (!/\sv\.?\s|^Re\s|^In re\s/.test(seg)) return null;
  const m = UK_NAME_BEFORE.exec(seg);
  if (!m) return null;
  let name = m[1]!.replace(SIGNAL_WORDS, '').replace(/[,\s]+$/, '').trim();
  // Keep from the first word of the name ("In Hadley v Baxendale" → "Hadley v Baxendale").
  name = name.replace(/^(?:the court in|in)\s+/i, '');
  return name.length >= 4 && /\sv\.?\s|^Re\s|^In re\s/.test(name) ? name : null;
}

/** "Case C-6/64 Costa v ENEL" — EU case names usually follow the case number. */
function nameAfter(text: string, end: number): string | null {
  const m = /^,?\s+([A-Z][^,;.()[\]\n]{1,80}?\s+v\.?\s+[^,;()[\]\n]{2,80}?)(?=\s*(?:[,;(\[]|EU:|ECLI|\.\s|\.$|$))/.exec(text.slice(end, end + 200));
  return m ? m[1]!.trim() : null;
}

// ───────────────────────── Extraction ─────────────────────────

/** Every UK and EU citation in `text` (US reporters come from extractCaseCitations). */
export function extractNonUsCitations(text: string): FoundCitation[] {
  const out: FoundCitation[] = [];
  for (const m of text.matchAll(NEUTRAL_RE)) {
    const [whole, year, court, division, num, sub, pin] = m;
    const start = m.index!;
    const core = whole.slice(0, whole.length - (pin?.length ?? 0));
    const c = COURT_CANON.get(court!.toLowerCase()) ?? court!.toUpperCase();
    const normalized = `[${year}] ${c} ${division ? `${division[0]!.toUpperCase()}${division.slice(1).toLowerCase()} ` : ''}${num}${sub ? ` (${DIVISION_CANON.get(sub.toLowerCase()) ?? sub})` : ''}`;
    // "[2020] EWCA 12" without Civ / Crim is not a valid neutral citation.
    if (c === 'EWCA' && !division) continue;
    out.push({ jurisdiction: 'UK', kind: 'uk_neutral', text: core, normalized, start, end: start + core.length, fullEnd: start + whole.length, caseName: nameBefore(text, start), year: year!, pin: pin?.replace(/^[\s,]+/, '').trim() || null });
  }
  for (const [re, kind] of [[SQUARE_REPORT_RE, 'square'], [ROUND_REPORT_RE, 'round'], [LR_RE, 'lr']] as const) {
    for (const m of text.matchAll(re)) {
      const [whole, year, vol, rep, page, pin] = m;
      const start = m.index!;
      const core = whole.slice(0, whole.length - (pin?.length ?? 0));
      const r = canonReport(rep!);
      const normalized = kind === 'square' ? `[${year}] ${vol ? `${Number(vol)} ` : ''}${r} ${page}`
        : kind === 'round' ? `(${year}) ${Number(vol)} ${r} ${page}` : `(${year}) LR ${Number(vol)} ${r} ${page}`;
      out.push({ jurisdiction: 'UK', kind: 'uk_report', text: core, normalized, start, end: start + core.length, fullEnd: start + whole.length, caseName: nameBefore(text, start), year: year!, pin: pin?.replace(/^[\s,]+|^\s*at\s+/g, '').trim() || null });
    }
  }
  for (const m of text.matchAll(EU_CASE_RE)) {
    const [whole, court, num, yy, appeal] = m;
    const start = m.index!;
    const normalized = `${court!.toUpperCase()}-${Number(num)}/${yy}${appeal ? ' P' : ''}`;
    const y = Number(yy);
    out.push({ jurisdiction: 'EU', kind: 'eu_case', text: whole, normalized, start, end: start + whole.length, fullEnd: start + whole.length, caseName: nameBefore(text, prefixStart(text, start)) ?? nameAfter(text, start + whole.length), year: String(y >= 53 ? 1900 + y : 2000 + y), pin: null });
  }
  for (const m of text.matchAll(EU_OLD_CASE_RE)) {
    const [whole, , num, yy] = m;
    const start = m.index!;
    const numStart = start + whole.indexOf(num!);
    if (out.some((o) => o.start <= numStart && numStart < o.end)) continue;
    const y = Number(yy);
    // Before 1989 the Court of Justice numbered cases without the "C-" prefix ("Case 26/62").
    if (y < 53 && y > 89 - 100) { /* 2000s numbers always carry C- or T- */ }
    out.push({ jurisdiction: 'EU', kind: 'eu_case', text: whole, normalized: `${Number(num)}/${yy}`, start, end: start + whole.length, fullEnd: start + whole.length, caseName: nameAfter(text, start + whole.length) ?? nameBefore(text, start), year: String(y >= 53 ? 1900 + y : 2000 + y), pin: null });
  }
  for (const m of text.matchAll(ECLI_RE)) {
    const [whole, court, year, num] = m;
    const start = m.index!;
    out.push({ jurisdiction: 'EU', kind: 'ecli', text: whole, normalized: `ECLI:EU:${court}:${year}:${num}`, start, end: start + whole.length, fullEnd: start + whole.length, caseName: nameBefore(text, start), year: year!, pin: null });
  }
  for (const m of text.matchAll(ECR_RE)) {
    const [whole, year, page] = m;
    const start = m.index!;
    out.push({ jurisdiction: 'EU', kind: 'eu_report', text: whole, normalized: `[${year}] ECR ${page!.replace(/\s/g, '').replace(/[‐‑‒–—]/, '-')}`, start, end: start + whole.length, fullEnd: start + whole.length, caseName: nameBefore(text, start), year: year!, pin: null });
  }
  // Overlaps (e.g. a report pattern inside a longer one): keep the longest match at each position.
  out.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: FoundCitation[] = [];
  for (const c of out) {
    const prev = kept.at(-1);
    if (prev && c.start < prev.end) continue;
    kept.push(c);
  }
  return kept;
}

/** "Case C-131/12" → the start of "Case", so the name before it is found. */
function prefixStart(text: string, start: number): number {
  const m = /(?:Joined\s+)?Cases?\s*$/.exec(text.slice(Math.max(0, start - 14), start));
  return m ? start - m[0].length : start;
}

/** All citations (US, UK, EU) in text order; a UK or EU match wins over an overlapping US one. */
export function extractAllCitations(text: string): FoundCitation[] {
  const nonUs = extractNonUsCitations(text);
  const us: FoundCitation[] = extractCaseCitations(text)
    .filter((r) => !nonUs.some((n) => r.start < n.fullEnd && n.start < r.end))
    .map((r) => ({
      jurisdiction: 'US', kind: 'us_reporter', text: r.text, normalized: r.normalized, start: r.start, end: r.end,
      fullEnd: usFullEnd(text, r.end), caseName: r.caseName, year: r.year, pin: r.pin,
    }));
  return [...nonUs, ...us].sort((a, b) => a.start - b.start);
}

/** End of a US citation including ", 1216" and "(9th Cir. 2011)". */
function usFullEnd(text: string, end: number): number {
  const m = /^(?:,\s*\d{1,5}(?:\s*[-–]\s*\d{1,5})?(?![\w]))?(?:\s*\([^()]{0,80}?\b(?:1[6-9]\d{2}|20\d{2})\))?/.exec(text.slice(end, end + 120));
  return end + (m?.[0].length ?? 0);
}

/** Only separators (and a pinpoint) between two citations: they cite the same decision. */
const PARALLEL_GAP = /^\s*[,;]?\s*$/;

/**
 * Group citations by decision: adjacent parallel citations (no case name or words between them) form one
 * group, and a later citation whose normalized form belongs to a group joins it.
 */
export function groupCitations(found: FoundCitation[], text: string): CitationGroup[] {
  const groups: CitationGroup[] = [];
  const byNormalized = new Map<string, CitationGroup>();
  let last: { group: CitationGroup; c: FoundCitation } | null = null;
  for (const c of found) {
    const key = c.normalized.toLowerCase();
    const gap = last ? text.slice(last.c.fullEnd, c.start) : null;
    // Parallel: right after the previous citation, and not a second case of a string cite (";" between US cites).
    const parallel = last && gap != null && PARALLEL_GAP.test(gap) && !(gap.includes(';') && c.jurisdiction === 'US')
      && !(last.c.kind === c.kind && c.kind === 'eu_case');
    let g = byNormalized.get(key);
    if (!g && parallel) {
      g = last!.group;
      if (!g.parallel.includes(c.normalized) && g.primary.normalized.toLowerCase() !== key) g.parallel.push(c.normalized);
    }
    if (!g) {
      g = { primary: c, parallel: [], occurrences: [], mentions: 0 };
      groups.push(g);
    }
    if (!(parallel && last!.group === g)) g.mentions++;
    if (!g.primary.caseName && c.caseName) g.primary = { ...g.primary, caseName: c.caseName };
    g.occurrences.push(c);
    byNormalized.set(key, g);
    last = { group: g, c };
  }
  return groups;
}
