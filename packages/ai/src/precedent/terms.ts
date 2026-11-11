/**
 * Comparable terms for the precedent bank: which playbook rules track a term that can be compared across
 * executed deals, and how the signed clause text reads as a value (for example "12 months of fees").
 * Pure functions: the same reading is used for the executed deals and for the finding being benchmarked,
 * so the two sides compare like with like.
 */
import type { PrecedentTopic } from '@edura/shared';

export interface TermValue {
  /** Comparison key: equal keys are the same position. */
  key: string;
  /** Human label, e.g. "12 months of fees". */
  label: string;
  /** Normalised fields stored on the position (e.g. { capMonths: 12 }). */
  fields: Record<string, unknown>;
  /** Number on the topic's unit (months, days, years) or 1/0 for auto-renewal; null when not numeric. */
  numeric: number | null;
}

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, eighteen: 18, twenty: 20, 'twenty-four': 24, 'twenty four': 24, 'twenty-six': 26, thirty: 30,
  'thirty-six': 36, 'thirty six': 36, forty: 40, sixty: 60, ninety: 90,
};
const NUM = '\\b(\\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|eighteen|twenty(?:[ -](?:four|six))?|thirty(?:[ -]six)?|forty|sixty|ninety)\\b';
const numberFrom = (s: string): number | null => (/^\d+$/.test(s) ? Number(s) : WORDS[s.toLowerCase()] ?? null);

/** The playbook topic a rule tracks, or null when the rule is not a comparable term. */
export function topicForRuleTitle(title: string): PrecedentTopic | null {
  const t = title.toLowerCase();
  if (/liabil/.test(t)) return 'liability_cap';
  if (/governing law/.test(t)) return 'governing_law';
  if (/payment|invoice/.test(t)) return 'payment_days';
  if (/^confidentiality( term)?$|confidentiality (term|period)|duration of confidential/.test(t)) return 'confidentiality_years';
  if (/terminat|notice/.test(t)) return 'notice_days';
  if (/renew/.test(t)) return 'auto_renewal';
  return null;
}

/** Stable key for a rule that is not a comparable topic (not compared across deals). */
export function ruleSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'rule';
}

function cut(s: string, n = 220): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t;
}

/** Reads one comparable value out of a clause. Null when the clause does not state one. */
export function normalizeTerm(topic: PrecedentTopic, clause: string): TermValue | null {
  const text = clause.replace(/\s+/g, ' ');
  switch (topic) {
    case 'liability_cap': {
      if (/\b(uncapped|unlimited)\b/i.test(text) && !new RegExp(`${NUM}(?:\\s*\\(\\d+\\))?\\s*months?`, 'i').test(text)) {
        return { key: 'uncapped', label: 'Uncapped', fields: { uncapped: true }, numeric: null };
      }
      const m = new RegExp(`${NUM}(?:\\s*\\(\\d+\\))?\\s*months?`, 'i').exec(text);
      const n = m ? numberFrom(m[1]!) : null;
      if (!n) return null;
      return { key: `cap:${n}`, label: `${n} months of fees`, fields: { capMonths: n }, numeric: n };
    }
    case 'governing_law': {
      const m = /(?:governed by|laws? of)\s+(?:the\s+)?(?:State of\s+|Commonwealth of\s+|Republic of\s+|Kingdom of\s+)?([A-Z][A-Za-z]+(?:\s+(?:and|of)?\s*[A-Z][A-Za-z]+){0,3})/.exec(clause);
      if (!m) return null;
      const law = m[1]!.trim();
      return { key: `law:${law.toLowerCase()}`, label: law, fields: { governingLaw: law }, numeric: null };
    }
    case 'payment_days': {
      const m = new RegExp(`(?:within|in)\\s+${NUM}(?:\\s*\\(\\d+\\))?\\s*(?:business\\s+)?days`, 'i').exec(text)
        ?? /\bnet\s+(\d{1,3})\b/i.exec(text);
      const n = m ? numberFrom(m[1]!) : null;
      if (!n) return null;
      return { key: `pay:${n}`, label: `${n} days`, fields: { paymentDays: n }, numeric: n };
    }
    case 'confidentiality_years': {
      if (/perpetu|indefinite|for so long as/i.test(text)) {
        return { key: 'perpetual', label: 'Perpetual', fields: { perpetual: true }, numeric: null };
      }
      const m = new RegExp(`${NUM}(?:\\s*\\(\\d+\\))?\\s*years?`, 'i').exec(text);
      const n = m ? numberFrom(m[1]!) : null;
      if (!n) return null;
      return { key: `conf:${n}`, label: `${n} years`, fields: { confidentialityYears: n }, numeric: n };
    }
    case 'notice_days': {
      const m = new RegExp(`${NUM}(?:\\s*\\(\\d+\\))?\\s*(?:calendar\\s+|business\\s+)?days?\\s*(?:of\\s+|prior\\s+|written\\s+|advance\\s+|the\\s+)*(?:written\\s+)?notice`, 'i').exec(text)
        ?? new RegExp(`notice[^.]{0,80}?${NUM}(?:\\s*\\(\\d+\\))?\\s*days`, 'i').exec(text);
      const n = m ? numberFrom(m[1]!) : null;
      if (!n) return null;
      return { key: `notice:${n}`, label: `${n} days' notice`, fields: { noticeDays: n }, numeric: n };
    }
    case 'auto_renewal': {
      if (/\b(?:shall not|will not|does not|do not|no)\s+(?:be\s+)?(?:automatically\s+)?renew|no automatic renewal/i.test(text)) {
        return { key: 'no', label: 'No auto-renewal', fields: { autoRenewal: false }, numeric: 0 };
      }
      if (/automatic(?:ally)?\s+renew|auto(?:matic)?(?:ally)?\s+renew/i.test(text)) {
        return { key: 'yes', label: 'Auto-renews', fields: { autoRenewal: true }, numeric: 1 };
      }
      return null;
    }
    default:
      return null;
  }
}

/** Short summary of a position for lists: "Liability cap: 12 months of fees", or the clause itself. */
export function positionSummary(ruleTitle: string, term: TermValue | null, clause: string): string {
  return term ? `${ruleTitle}: ${term.label}` : cut(clause, 200);
}

/** Unit label for drift charts. */
export const TOPIC_UNITS: Record<PrecedentTopic, string> = {
  liability_cap: 'months of fees', governing_law: '', payment_days: 'days', confidentiality_years: 'years',
  notice_days: 'days', auto_renewal: '% of deals',
};
