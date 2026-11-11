/**
 * Aggregate per-citing-opinion treatments into one flag for a cited case:
 * - red: overruled / abrogated by a higher or the same court
 * - amber: criticized, questioned, limited or distinguished (or negative history reported by a lower court)
 * - green: followed
 * - grey: no data, only neutral mentions, or not resolved
 */
import { CASE_TREATMENTS, type CaseTreatmentValue, type CiteFlag } from '@edura/shared';

/** State courts of last resort in CourtListener's court ids (the ones commonly cited). */
const STATE_HIGH = new Set([
  'ala', 'alaska', 'ariz', 'ark', 'cal', 'colo', 'conn', 'del', 'dc', 'fla', 'ga', 'haw', 'idaho', 'ill', 'ind', 'iowa', 'kan', 'ky', 'la',
  'me', 'md', 'mass', 'mich', 'minn', 'miss', 'mo', 'mont', 'neb', 'nev', 'nh', 'nj', 'nm', 'ny', 'nc', 'nd', 'ohio', 'okla', 'or', 'pa',
  'ri', 'sc', 'sd', 'tenn', 'tex', 'texcrimapp', 'utah', 'vt', 'va', 'wash', 'wva', 'wis', 'wyo',
]);

/**
 * Rough rank of a court for "higher or same court": 3 Supreme Court; 2 federal circuits and state supreme
 * courts; 1 everything else (district, bankruptcy, state intermediate and trial courts). Null when unknown.
 */
export function courtRank(courtId: string | null | undefined): number | null {
  const id = (courtId ?? '').trim().toLowerCase();
  if (!id) return null;
  if (id === 'scotus') return 3;
  if (/^ca(\d{1,2}|dc|fc)$/.test(id) || STATE_HIGH.has(id)) return 2;
  return 1;
}

export function emptyCounts(): Record<CaseTreatmentValue, number> {
  return Object.fromEntries(CASE_TREATMENTS.map((t) => [t, 0])) as Record<CaseTreatmentValue, number>;
}

const NEGATIVE: CaseTreatmentValue[] = ['criticized', 'questioned', 'limited', 'distinguished'];

export function aggregateTreatments(
  citedCourtId: string | null | undefined,
  evidence: { treatment: CaseTreatmentValue; courtId?: string | null; caseName?: string }[],
): { flag: CiteFlag; reason: string; counts: Record<CaseTreatmentValue, number> } {
  const counts = emptyCounts();
  for (const e of evidence) counts[e.treatment]++;
  const cited = courtRank(citedCourtId);
  const overruling = evidence.filter((e) => e.treatment === 'overruled');
  // Unknown ranks count as "same court": the safer reading.
  const binding = overruling.filter((e) => { const r = courtRank(e.courtId); return r == null || cited == null || r >= cited; });
  if (binding.length) {
    return { flag: 'red', counts, reason: `Overruled or abrogated according to ${binding.length} citing opinion${binding.length === 1 ? '' : 's'} of a higher or the same court${binding[0]?.caseName ? ` (e.g. ${binding[0].caseName})` : ''}.` };
  }
  const negative = NEGATIVE.reduce((n, t) => n + counts[t], 0);
  if (overruling.length || negative) {
    const parts = [
      ...NEGATIVE.filter((t) => counts[t]).map((t) => `${t} ${counts[t]}×`),
      ...(overruling.length ? [`negative history reported by ${overruling.length} lower-court opinion${overruling.length === 1 ? '' : 's'}`] : []),
    ];
    return { flag: 'amber', counts, reason: `Caution: ${parts.join(', ')}.` };
  }
  if (counts.followed) return { flag: 'green', counts, reason: `Followed in ${counts.followed} citing opinion${counts.followed === 1 ? '' : 's'}; no negative treatment found in those checked.` };
  if (!evidence.length) return { flag: 'grey', counts, reason: 'No citing opinions found in the citation graph.' };
  return { flag: 'grey', counts, reason: `Cited ${evidence.length}× without a clear treatment signal.` };
}
