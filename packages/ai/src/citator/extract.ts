/**
 * Pattern-based case citation extraction for common US reporters ("550 U.S. 544", "652 F.3d 1202, 1216
 * (9th Cir. 2011)"). It is the fallback when CourtListener's citation lookup is unavailable (no token,
 * rate limit, network) and catches citations the lookup did not return. Statutes, id. and supra are not cases.
 */

/** Canonical reporter abbreviations (spaces as CourtListener writes them). */
export const US_REPORTERS = [
  'U.S.', 'S. Ct.', 'L. Ed.', 'L. Ed. 2d', 'U.S.L.W.',
  'F.', 'F.2d', 'F.3d', 'F.4th', 'F. Supp.', 'F. Supp. 2d', 'F. Supp. 3d', 'F. App\'x', 'Fed. Appx.', 'F.R.D.', 'B.R.', 'Fed. Cl.', 'T.C.',
  'A.', 'A.2d', 'A.3d', 'P.', 'P.2d', 'P.3d', 'N.E.', 'N.E.2d', 'N.E.3d', 'N.W.', 'N.W.2d', 'S.E.', 'S.E.2d', 'S.W.', 'S.W.2d', 'S.W.3d',
  'So.', 'So. 2d', 'So. 3d',
  'Cal.', 'Cal. 2d', 'Cal. 3d', 'Cal. 4th', 'Cal. 5th', 'Cal. App.', 'Cal. App. 2d', 'Cal. App. 3d', 'Cal. App. 4th', 'Cal. App. 5th',
  'Cal. Rptr.', 'Cal. Rptr. 2d', 'Cal. Rptr. 3d',
  'N.Y.', 'N.Y.2d', 'N.Y.3d', 'A.D.', 'A.D.2d', 'A.D.3d', 'N.Y.S.', 'N.Y.S.2d', 'N.Y.S.3d', 'Misc. 2d', 'Misc. 3d',
  'Ill. 2d', 'Ill. App. 3d', 'Mass.', 'Mich.', 'N.J.', 'Pa.', 'Ohio St. 3d', 'Wis. 2d', 'Wash. 2d', 'Tex.', 'Del. Ch.',
  // Phase 14 — P3: more regional and state reporters (official state reports and intermediate appellate courts).
  'N.W.3d', 'S.E.3d', 'P.4th', 'A.4th', 'F. Cas.', 'Ct. Cl.', 'Cl. Ct.', 'Vet. App.', 'M.J.', 'C.M.A.',
  'N.H.', 'Me.', 'Vt.', 'Conn.', 'Conn. App.', 'R.I.', 'N.J. Super.', 'N.J. Eq.', 'Pa. Super.', 'Pa. Commw.', 'Del.', 'Md.', 'Md. App.',
  'Va.', 'Va. App.', 'W. Va.', 'N.C.', 'N.C. App.', 'S.C.', 'Ga.', 'Ga. App.', 'Fla.', 'Ala.', 'Miss.', 'La.', 'Tenn.', 'Tenn. App.', 'Ky.',
  'Ohio St.', 'Ohio St. 2d', 'Ohio App.', 'Ohio App. 2d', 'Ohio App. 3d', 'Ohio Misc. 2d', 'Ind.', 'Ind. App.', 'Ill.', 'Ill. App.', 'Ill. App. 2d', 'Ill. Dec.',
  'Iowa', 'Minn.', 'Wis.', 'Mo.', 'Mo. App.', 'Kan.', 'Kan. App. 2d', 'Neb.', 'Neb. App.', 'S.D.', 'N.D.', 'Okla.', 'Ark.', 'Ark. App.',
  'Tex. Crim.', 'Colo.', 'Colo. App.', 'Ariz.', 'Ariz. App.', 'N.M.', 'Utah', 'Utah 2d', 'Nev.', 'Idaho', 'Mont.', 'Wyo.',
  'Wash.', 'Wash. App.', 'Wash. App. 2d', 'Wn.2d', 'Or.', 'Or. App.', 'Haw.', 'Haw. App.', 'Alaska', 'Cal. App. Supp.',
  'Mass. App. Ct.', 'Mich. App.', 'App. Div.', 'Misc.',
] as const;

export interface RegexCitation {
  /** Text as written, from volume to page (pin and parenthetical excluded). */
  text: string;
  volume: string;
  reporter: string;
  page: string;
  pin: string | null;
  /** "550 U.S. 544" with the canonical reporter. */
  normalized: string;
  start: number;
  end: number;
  caseName: string | null;
  /** Court and year from the parenthetical, e.g. "9th Cir." and "2011". */
  court: string | null;
  year: string | null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A reporter pattern that tolerates missing / extra spaces ("F. Supp. 2d" ≈ "F.Supp.2d", "F. 3d" ≈ "F.3d"). */
function reporterPattern(r: string): string {
  // Split into tokens at spaces and between "." and a digit, then allow optional whitespace between tokens.
  const tokens = r.replace(/\.(?=\d)/g, '. ').split(/\s+/).filter(Boolean);
  return tokens.map((t) => escapeRe(t).replace(/'/g, "['’]")).join('\\s*');
}

const BY_PATTERN = [...US_REPORTERS].sort((a, b) => b.length - a.length);
const REPORTER_RE = BY_PATTERN.map(reporterPattern).join('|');
const CITE_RE = new RegExp(
  `(?<![\\w.])(\\d{1,4})\\s+(${REPORTER_RE})\\s+(\\d{1,5})(?![\\w])(?:,\\s*(\\d{1,5}(?:\\s*[-–]\\s*\\d{1,5})?)(?![\\w])(?!\\s+(?:${REPORTER_RE})\\s+\\d))?(?:\\s*\\(([^()]{0,80}?)\\b(1[6-9]\\d{2}|20\\d{2})\\))?`,
  'g',
);

const squash = (s: string) => s.replace(/[\s]+/g, '').replace(/’/g, "'").toLowerCase();
const CANONICAL = new Map(US_REPORTERS.map((r) => [squash(r), r]));

export function canonicalReporter(written: string): string {
  return CANONICAL.get(squash(written)) ?? written.replace(/\s+/g, ' ').trim();
}

export function normalizeCitation(volume: string, reporter: string, page: string): string {
  return `${Number(volume)} ${canonicalReporter(reporter)} ${page}`;
}

const NAME_WORD = "[A-Z0-9&][\\w.'’&,-]*";
const LOWER_WORD = "(?:of|the|and|for|in|on|de|ex|rel\\.|v\\.|&)";
/** "<Party> v. <Party>, " right before the citation (party names up to ~8 words, small words allowed). */
const CASE_NAME_RE = new RegExp(
  `((?:In re|Ex parte|Matter of)\\s+(?:${NAME_WORD}|${LOWER_WORD})(?:\\s+(?:${NAME_WORD}|${LOWER_WORD})){0,8}|${NAME_WORD}(?:\\s+(?:${NAME_WORD}|${LOWER_WORD})){0,7}\\s+v\\.?\\s+${NAME_WORD}(?:\\s+(?:${NAME_WORD}|${LOWER_WORD})){0,8}),?\\s*$`,
);
const SIGNALS = /^(?:(?:See|see|Cf\.|cf\.|But|but|Accord|accord|Compare|compare|E\.g\.,?|e\.g\.,?|also|generally|with|and)\s+)+/;

const ABBREVIATIONS = new Set(['v', 'vs', 'corp', 'inc', 'co', 'ltd', 'llc', 'llp', 'bros', 'assn', "ass'n", 'dept', "dep't", 'no', 'nos', 'st',
  'mr', 'ms', 'mrs', 'dr', 'jr', 'sr', 'ex', 'rel', 'intl', "int'l", 'nat', "nat'l", 'gov', "gov't", 'cnty', 'bd', 'comm', "comm'n", 'univ',
  'mfg', 'sec', 'cf', 'am', 'ins', 'tel', 'elec', 'hosp', 'med', 'ctr', 'auth', 'cal', 'ill', 'mass', 'tex', 'fla', 'pa']);

/** The case name written just before a citation, or null. */
export function caseNameBefore(text: string, start: number): string | null {
  const window = text.slice(Math.max(0, start - 200), start);
  // Stop at the previous sentence or citation boundary (not at "Corp." / "v." / "Inc." inside a name).
  let cut = -1;
  for (const m of window.matchAll(/([\w'’]*)([.;:!?])["'”’)]*\s+|\n/g)) {
    const word = m[1] ?? '';
    if (m[2] === '.' && (ABBREVIATIONS.has(word.toLowerCase()) || /^[A-Z]$/.test(word))) continue;
    cut = m.index! + m[0].length - 1;
  }
  let seg = cut >= 0 ? window.slice(cut + 1) : window;
  seg = seg.replace(/^[\s"“(]+/, '');
  const m = CASE_NAME_RE.exec(seg);
  if (!m) return null;
  const name = m[1]!.replace(SIGNALS, '').replace(/[,\s]+$/, '').replace(/^\*+|\*+$/g, '').trim();
  return name.length >= 4 ? name : null;
}

/** Find US case citations in `text`. Repeated citations are all returned (callers group by `normalized`). */
export function extractCaseCitations(text: string): RegexCitation[] {
  const out: RegexCitation[] = [];
  for (const m of text.matchAll(CITE_RE)) {
    const [, volume, reporter, page, pin, courtPart, year] = m;
    const start = m.index!;
    const coreEnd = start + m[0].indexOf(page!, m[1]!.length + reporter!.length) + page!.length;
    const court = courtPart?.replace(/[,\s]+$/, '').trim() || null;
    out.push({
      text: text.slice(start, coreEnd),
      volume: volume!, reporter: canonicalReporter(reporter!), page: page!, pin: pin ?? null,
      normalized: normalizeCitation(volume!, reporter!, page!),
      start, end: coreEnd,
      caseName: caseNameBefore(text, start),
      court, year: year ?? null,
    });
  }
  return out;
}
