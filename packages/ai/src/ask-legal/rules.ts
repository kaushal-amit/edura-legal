// Phase 13 — L1: Ask Legal routing rules and topic classifier. Pure and deterministic (no model call), so a rule that
// must send a question to a lawyer always does, and the analytics topic of a question never depends on a model.
import type { AskLegalContext, AskLegalRouteTopic, AskLegalRoutingRule, AskLegalTopic } from '@edura/shared';

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/** True when the phrase occurs as whole words (case and accents ignored). */
export function containsPhrase(text: string, phrase: string): boolean {
  const p = norm(phrase).trim();
  if (!p) return false;
  const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'u').test(norm(text));
}

/** Lexicons of the sensitive topics a rule can route (English plus the most common German, French and Spanish terms). */
export const ROUTE_TOPIC_LEXICON: Record<AskLegalRouteTopic, string[]> = {
  litigation: [
    'lawsuit', 'sue', 'sued', 'suing', 'litigation', 'court', 'legal action', 'tribunal', 'arbitration', 'claim against us',
    'letter before action', 'cease and desist', 'injunction', 'settlement offer', 'served with', 'klage', 'gericht', 'proces', 'tribunal', 'demanda',
  ],
  employment_dispute: [
    'grievance', 'dismissal', 'unfair dismissal', 'constructive dismissal', 'wrongful termination', 'fired', 'disciplinary',
    'harassment', 'discrimination', 'bullying', 'employment tribunal', 'redundancy dispute', 'kundigung', 'licenciement', 'despido',
  ],
  regulatory_investigation: [
    'regulator', 'investigation', 'dawn raid', 'inquiry', 'enquiry', 'subpoena', 'enforcement', 'information request from',
    'competition authority', 'data protection authority', 'supervisory authority', 'fca', 'sec', 'cma', 'ico', 'cnil', 'bafin', 'ermittlung', 'enquete',
  ],
  data_breach: ['data breach', 'personal data breach', 'hacked', 'ransomware', 'leaked', 'data leak', 'lost laptop', 'phishing attack', 'datenpanne'],
  whistleblowing: ['whistleblow', 'whistleblower', 'whistleblowing', 'report misconduct', 'fraud allegation', 'bribery allegation', 'hinweisgeber', 'lanceur d alerte'],
  criminal: ['police', 'arrest', 'arrested', 'criminal', 'prosecution', 'prosecutor', 'fraud investigation', 'polizei', 'staatsanwalt'],
};

const TOPIC_LEXICON: Array<[AskLegalTopic, string[]]> = [
  ['litigation', ROUTE_TOPIC_LEXICON.litigation],
  ['regulatory', [...ROUTE_TOPIC_LEXICON.regulatory_investigation, ...ROUTE_TOPIC_LEXICON.criminal]],
  ['nda', ['nda', 'non-disclosure', 'non disclosure', 'confidentiality agreement', 'confidential information', 'geheimhaltung', 'confidentialite']],
  ['privacy', ['gdpr', 'personal data', 'privacy', 'data protection', 'dpa', 'data processing', 'cookie', 'consent', 'data subject', 'datenschutz', ...ROUTE_TOPIC_LEXICON.data_breach]],
  ['employment', ['employee', 'employment', 'hiring', 'contractor', 'overtime', 'holiday', 'leave', 'remote work', 'payroll', 'hr', ...ROUTE_TOPIC_LEXICON.employment_dispute]],
  ['compliance', ['gift', 'gifts', 'hospitality', 'bribery', 'anti-bribery', 'sanctions', 'conflict of interest', 'expenses', 'code of conduct', 'export control', ...ROUTE_TOPIC_LEXICON.whistleblowing]],
  ['marketing', ['marketing', 'advertising', 'claim', 'social media', 'testimonial', 'endorsement', 'promotion', 'competition rules', 'newsletter']],
  ['ip', ['trademark', 'copyright', 'patent', 'logo', 'intellectual property', 'open source', 'licence', 'license', 'brand']],
  ['procurement', ['vendor', 'supplier', 'purchase order', 'procurement', 'tender', 'rfp', 'saas', 'subscription', 'onboarding a supplier']],
  ['corporate', ['board', 'shareholder', 'signatory', 'sign on behalf', 'power of attorney', 'authority to sign', 'subsidiary', 'entity']],
  ['contracts', ['contract', 'agreement', 'terms', 'clause', 'liability', 'indemnity', 'renewal', 'termination', 'sign', 'msa', 'sow', 'order form']],
];

/** The analytics topic of a question: the first lexicon (most sensitive first) with the most hits. */
export function classifyAskLegalTopic(text: string): AskLegalTopic {
  let best: AskLegalTopic = 'other';
  let bestHits = 0;
  for (const [topic, words] of TOPIC_LEXICON) {
    const hits = words.filter((w) => containsPhrase(text, w)).length;
    if (hits > bestHits) { best = topic; bestHits = hits; }
  }
  return best;
}

export function routeTopicsOf(text: string): AskLegalRouteTopic[] {
  return (Object.keys(ROUTE_TOPIC_LEXICON) as AskLegalRouteTopic[]).filter((t) => ROUTE_TOPIC_LEXICON[t].some((w) => containsPhrase(text, w)));
}

const MULT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, millions: 1e6, bn: 1e9, billion: 1e9 };
const CURRENCY = '(?:€|\\$|£|eur|euros?|usd|dollars?|gbp|pounds?|chf|sek|nok|dkk)';

/**
 * Money amounts mentioned in the text. A number counts as money only with a currency marker or a k/m/bn multiplier,
 * so "2 years" or "clause 14" never trip a value threshold. Amounts are compared at face value (no conversion).
 */
export function amountsIn(text: string): number[] {
  const out: number[] = [];
  const re = new RegExp(`(${CURRENCY})?\\s?(\\d{1,3}(?:[,.\\s]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?)\\s?(k|m|mn|bn|thousand|millions?|billion)?\\b\\s?(${CURRENCY})?`, 'gi');
  for (const m of text.matchAll(re)) {
    const [, pre, num, mult, post] = m;
    if (!pre && !post && !mult) continue;
    let digits = num!;
    if (/^\d{1,3}([,.\s]\d{3})+([.,]\d+)?$/.test(digits)) {
      // 1,250,000 or 1.250.000 (thousands separators), optionally with decimals.
      const parts = digits.split(/[,.\s]/);
      const last = parts[parts.length - 1]!;
      digits = last.length === 3 ? parts.join('') : `${parts.slice(0, -1).join('')}.${last}`;
    } else {
      digits = digits.replace(',', '.');
    }
    const n = Number(digits) * (mult ? MULT[mult.toLowerCase()] ?? 1 : 1);
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  return out;
}

export interface AskLegalRuleMatch { rule: AskLegalRoutingRule; detail: string }

/**
 * The first active routing rule that matches the question (and its context fields). Keyword rules match whole words,
 * topic rules use the built-in lexicons, value rules compare the largest amount mentioned or the stated contract value.
 */
export function matchAskLegalRule(rules: AskLegalRoutingRule[], question: string, context: AskLegalContext = {}): AskLegalRuleMatch | null {
  const text = [question, context.counterparty ?? '', context.department ?? ''].join(' \n ');
  const topics = new Set(routeTopicsOf(text));
  const values = [...amountsIn(question), ...(typeof context.contractValue === 'number' ? [context.contractValue] : [])];
  const maxValue = values.length ? Math.max(...values) : null;
  for (const rule of rules) {
    if (!rule.active) continue;
    if (rule.kind === 'keyword') {
      const hit = rule.keywords.find((k) => containsPhrase(text, k));
      if (hit) return { rule, detail: hit };
    } else if (rule.kind === 'topic' && rule.topic) {
      if (topics.has(rule.topic)) return { rule, detail: rule.topic };
    } else if (rule.kind === 'value_threshold' && rule.threshold && maxValue != null && maxValue >= rule.threshold) {
      return { rule, detail: String(maxValue) };
    }
  }
  return null;
}

/** Rules a new configuration starts with: sensitive topics and large contracts always go to a lawyer. */
export function defaultAskLegalRules(): AskLegalRoutingRule[] {
  const topic = (id: string, name: string, t: AskLegalRouteTopic): AskLegalRoutingRule => ({
    id, name, kind: 'topic', keywords: [], topic: t, threshold: null, message: '', active: true,
  });
  return [
    topic('litigation', 'Litigation and disputes', 'litigation'),
    topic('employment', 'Employment disputes', 'employment_dispute'),
    topic('regulatory', 'Regulatory investigations', 'regulatory_investigation'),
    topic('breach', 'Data breaches', 'data_breach'),
    { id: 'value', name: 'Contracts above 100,000', kind: 'value_threshold', keywords: [], topic: null, threshold: 100_000, message: '', active: true },
  ];
}
