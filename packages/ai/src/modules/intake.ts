// Phase 3 — Intake AI: structured triage of a new request (fast tier, jsonSchema, deterministic mock).
// Rules, field validation and missing-detail checks are pure and live in ../intake/*.ts.
import type { IntakeFieldDTO, IntakePriorityLevel, ModelTier } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { intakeAnswerGaps } from '../intake/fields.js';
import { INTAKE_TRIAGE_SYSTEM } from '../intake/prompts.js';

export { evaluateIntakeRules, intakeConditionHolds } from '../intake/rules.js';
export type { IntakeRuleAction, IntakeRuleCondition, IntakeRuleInput, IntakeRuleMatch, IntakeRuleRequest } from '../intake/rules.js';
export { normalizeIntakeAnswers, intakeAnswerGaps, INTAKE_ANSWER_MAX_CHARS } from '../intake/fields.js';
export type { AnswerIssue } from '../intake/fields.js';

const PRIORITIES: IntakePriorityLevel[] = ['low', 'normal', 'high', 'urgent'];

/** Structured output for triage. Every object is closed and every property required. */
export const INTAKE_TRIAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'suggestedTypeId', 'priority', 'riskFlags', 'missingDetails'],
  properties: {
    summary: { type: 'string' },
    suggestedTypeId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
    riskFlags: { type: 'array', items: { type: 'string' } },
    missingDetails: { type: 'array', items: { type: 'string' } },
  },
} as const;

export interface IntakeTriageType { id: string; name: string; description: string; fields: IntakeFieldDTO[] }

export interface IntakeTriageInput {
  workspaceId: string;
  userId: string | null;
  allowedModelTiers?: ModelTier[];
  request: { title: string; description: string; answers: Record<string, unknown>; typeId: string | null };
  types: IntakeTriageType[];
  /** Attachment name and a bounded excerpt of its text. Untrusted. */
  attachments: { name: string; text: string }[];
}

export interface IntakeTriageResult {
  summary: string;
  suggestedTypeId: string | null;
  priority: IntakePriorityLevel;
  riskFlags: string[];
  missingDetails: string[];
}

const RISK_PATTERNS: Array<[RegExp, string]> = [
  [/indemn/, 'Indemnity'],
  [/liabilit/, 'Liability'],
  [/personal data|gdpr|\bdpa\b|data protection/, 'Personal data'],
  [/terminat/, 'Termination'],
  [/exclusiv/, 'Exclusivity'],
  [/non-?compet|non-?solicit/, 'Restrictive covenant'],
  [/penalt|liquidated damages/, 'Penalties'],
  [/warrant|guarantee/, 'Warranty or guarantee'],
  [/cross-border|overseas|outside the (eu|uk|european)|international transfer/, 'Cross-border'],
  [/public claim|marketing claim|claim that|we claim/, 'Public claim'],
];

const STOP = new Set(['this', 'that', 'with', 'from', 'your', 'have', 'will', 'what', 'when', 'where', 'need', 'for', 'and', 'the', 'are', 'our', 'their']);

function words(s: string): string[] {
  return s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !STOP.has(w));
}

function firstSentence(s: string, max = 180): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const m = clean.match(/^(.{10,}?[.!?])(\s|$)/);
  const sentence = (m ? m[1]! : clean).trim();
  return sentence.length > max ? `${sentence.slice(0, max).replace(/\s+\S*$/, '')}...` : sentence;
}

/** Deterministic triage computed from the real inputs. Used by the MockProvider and as the reply shape. */
export function mockIntakeTriage(input: IntakeTriageInput): IntakeTriageResult {
  const { request, types, attachments } = input;
  const answerText = Object.values(request.answers).filter((v) => typeof v === 'string').join(' ');
  const text = `${request.title} ${request.description} ${answerText}`;
  const lower = text.toLowerCase();

  let suggestedTypeId = request.typeId && types.some((t) => t.id === request.typeId) ? request.typeId : null;
  if (!suggestedTypeId) {
    let best = 0;
    for (const t of types) {
      const terms = new Set(words(`${t.name} ${t.description}`));
      const score = words(lower).filter((w) => terms.has(w)).length;
      if (score > best) { best = score; suggestedTypeId = t.id; }
    }
  }
  const type = types.find((t) => t.id === suggestedTypeId) ?? null;

  let priority: IntakePriorityLevel = 'normal';
  if (/\burgent\b|\basap\b|\bimmediately\b|\bemergency\b/.test(lower)) priority = 'urgent';
  else if (/\btoday\b|\btomorrow\b|\bdeadline\b|\bhearing\b|\bthis week\b|\bcourt\b/.test(lower)) priority = 'high';

  const riskFlags = RISK_PATTERNS.filter(([re]) => re.test(lower)).map(([, label]) => label);

  const missing = type ? intakeAnswerGaps(type.fields, request.answers, attachments.length) : [];
  if (request.description.trim().length < 15) missing.push('Can you describe what you need in a few sentences?');
  const missingDetails = [...new Set(missing)].slice(0, 4);

  const subject = type ? type.name : 'request';
  const lead = firstSentence(request.description) || 'No description was given.';
  const summary = `(mock) ${subject}: ${request.title.trim()}. ${lead}`.slice(0, 600);

  return { summary, suggestedTypeId, priority, riskFlags, missingDetails };
}

/** Escape angle brackets so untrusted text cannot close our delimiter tags. */
function delimit(s: string, max: number): string {
  return s.slice(0, max).replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Triage a new or updated request. Tier: fast (classification). Never throws on a bad model reply. */
export async function triageIntakeRequest(input: IntakeTriageInput): Promise<IntakeTriageResult> {
  const mock = mockIntakeTriage(input);
  const typeLines = input.types.map((t) => `<type id="${t.id}" name="${delimit(t.name, 120)}">${delimit(t.description, 400)}</type>`).join('\n');
  const answerLines = Object.entries(input.request.answers)
    .map(([k, v]) => `<answer key="${k}">${delimit(String(v ?? ''), 1000)}</answer>`).join('\n');
  const attachmentLines = input.attachments
    .map((a) => `<attachment name="${delimit(a.name, 200)}">${delimit(a.text, 4000)}</attachment>`).join('\n');
  const body = [
    `<types>\n${typeLines}\n</types>`,
    `<request>\n<title>${delimit(input.request.title, 300)}</title>\n<description>${delimit(input.request.description, 6000)}</description>\n${answerLines}\n</request>`,
    attachmentLines ? `<attachments>\n${attachmentLines}\n</attachments>` : '',
  ].filter(Boolean).join('\n\n');

  const res = await callLLM({
    task: 'intake',
    tier: 'fast',
    model: modelFor('fast', input.allowedModelTiers),
    system: INTAKE_TRIAGE_SYSTEM,
    messages: [{ role: 'user', content: body }],
    maxTokens: 1200,
    jsonSchema: INTAKE_TRIAGE_SCHEMA as unknown as Record<string, unknown>,
    mock: { reply: mock },
  }, { workspaceId: input.workspaceId, userId: input.userId, feature: 'intake' });

  const parsed = extractJson<Record<string, unknown>>(res.text);
  if (!parsed || typeof parsed !== 'object') {
    return {
      summary: 'Automatic triage did not return a result. Review the request directly.',
      suggestedTypeId: null, priority: 'normal', riskFlags: [], missingDetails: [],
    };
  }
  const typeIds = new Set(input.types.map((t) => t.id));
  const suggested = typeof parsed.suggestedTypeId === 'string' && typeIds.has(parsed.suggestedTypeId) ? parsed.suggestedTypeId : null;
  const priority = PRIORITIES.includes(parsed.priority as IntakePriorityLevel) ? (parsed.priority as IntakePriorityLevel) : 'normal';
  const strings = (v: unknown, n: number, max: number): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, max)).filter(Boolean).slice(0, n) : [];
  return {
    summary: (typeof parsed.summary === 'string' ? parsed.summary.trim() : '').slice(0, 1200) || mock.summary,
    suggestedTypeId: suggested,
    priority,
    riskFlags: strings(parsed.riskFlags, 12, 120),
    missingDetails: strings(parsed.missingDetails, 4, 300),
  };
}
