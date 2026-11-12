/**
 * Phase 8 - H1: guided-interview mode of the playbook builder. Instead of drafting from templates only, the assistant asks
 * structured questions about positions nobody has written down, then converts the answers into playbook rules. Every
 * rule cites the answer it came from (the answer text is the "source clause", so the existing source viewer shows it).
 */
import type { BuilderRule, ModelTier, PlaybookSeverity, RuleSourceCitation } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { organisationContextBlock } from '../context-p8.js';

interface Ctx { workspaceId: string; userId?: string | null; allowed?: ModelTier[]; signal?: AbortSignal }
const usage = (c: Ctx) => ({ workspaceId: c.workspaceId, userId: c.userId ?? null, feature: 'contracts' });

export interface InterviewQ { id: string; topic: string; question: string; hint: string }
export interface InterviewA { questionId: string; answer: string }

/** Topics every commercial playbook should have a position on, with the question that draws the position out. */
const TOPIC_BANK: { topic: string; question: string; hint: string; match: RegExp; types?: RegExp }[] = [
  { topic: 'Limitation of liability', match: /liabilit/i, question: 'What is the most we will accept as a liability cap (as a multiple of fees or a fixed amount), and are there losses that must stay uncapped?', hint: 'For example: 12 months of fees; uncapped for death, fraud and data breach.' },
  { topic: 'Indemnities', match: /indemn/i, question: 'Which indemnities will we give, and which will we never give?', hint: 'For example: IP infringement yes; general third-party claims no.' },
  { topic: 'Governing law and disputes', match: /governing|jurisdiction|dispute|law/i, question: 'Which governing law and forum do we insist on, and which alternatives are acceptable?', hint: 'For example: England and Wales; New York acceptable for US counterparties.' },
  { topic: 'Payment terms', match: /payment|fees|invoice/i, question: 'What payment terms do we require, and how far can we stretch them?', hint: 'For example: 30 days; up to 60 days with director approval.' },
  { topic: 'Termination', match: /terminat/i, question: 'When must we be able to terminate (for convenience, for breach, insolvency), and what notice periods are acceptable?', hint: 'For example: 30 days for convenience after the first year.' },
  { topic: 'Confidentiality', match: /confiden/i, question: 'How long must confidentiality last, and what exceptions or carve-outs do we require?', hint: 'For example: 5 years after termination; trade secrets indefinitely.' },
  { topic: 'Data protection', match: /data|privacy|gdpr/i, question: 'What do we require when the counterparty handles personal data (DPA, sub-processors, transfers, breach notice period)?', hint: 'For example: DPA mandatory; 48-hour breach notice.' },
  { topic: 'Intellectual property', match: /intellectual|ownership|licen[cs]e|\bip\b/i, question: 'Who must own the work product and background IP, and what licences will we grant or accept?', hint: 'For example: we own deliverables; vendor keeps background IP with a perpetual licence to us.' },
  { topic: 'Assignment and change of control', match: /assign|change of control/i, question: 'Can the counterparty assign or subcontract without our consent, and do we need consent rights on a change of control?', hint: 'For example: consent required, not unreasonably withheld.' },
  { topic: 'Warranties and service levels', match: /warrant|service level|\bsla\b/i, question: 'Which warranties and service levels do we require, and what remedies apply if they are missed?', hint: 'For example: 99.9% uptime; service credits plus termination right after three misses.' },
  { topic: 'Insurance', match: /insur/i, question: 'What insurance must the counterparty carry, and at what minimum cover?', hint: 'For example: professional indemnity of at least 5 million.' },
  { topic: 'Exclusivity and non-compete', match: /exclusiv|non-?compete|restrictive/i, question: 'Will we accept exclusivity or non-compete obligations, and on what scope and duration?', hint: 'For example: never exclusive; at most 6 months non-solicit of staff.' },
];

const SEVERITIES: PlaybookSeverity[] = ['low', 'medium', 'high'];
const HIGH = /liabilit|indemn|data|confidential|intellectual|terminat|exclusiv/i;

const newId = (i: number) => `q${i + 1}`;

/** Deterministic question set: topics the draft does not cover yet, plus any extra topics the user named. */
export function defaultInterviewQuestions(a: { contractType: string; partySide: string; draftTitles: string[]; extraTopics?: string[] }): InterviewQ[] {
  const titles = a.draftTitles.join(' | ');
  const uncovered = TOPIC_BANK.filter((t) => !t.match.test(titles));
  const picked = (uncovered.length ? uncovered : TOPIC_BANK).slice(0, 8);
  const qs: InterviewQ[] = picked.map((t, i) => ({
    id: newId(i), topic: t.topic, hint: t.hint,
    question: a.partySide ? `${t.question} (We act for the ${a.partySide}.)` : t.question,
  }));
  for (const topic of a.extraTopics ?? []) {
    const clean = topic.trim().slice(0, 120);
    if (!clean || qs.some((q) => q.topic.toLowerCase() === clean.toLowerCase())) continue;
    qs.push({ id: newId(qs.length), topic: clean, question: `What is our standard position on ${clean.toLowerCase()}, what could we concede, and what would we never accept?`, hint: '' });
  }
  return qs.slice(0, 20);
}

export const INTERVIEW_QUESTIONS_SYSTEM = `You are a senior commercial lawyer interviewing a colleague to capture negotiating positions that have never been written down.

You receive the contract type, the side we act for, the topics the playbook already covers and optional extra topics. Write 6-10 short, structured questions, one per topic the playbook does NOT yet cover (add the extra topics). Each question asks for a concrete position: the preferred position, what may be conceded, and what is never acceptable. Include a short example answer as the hint.

Return JSON only: {"questions": [{"topic": "...", "question": "...", "hint": "..."}]}.`;

export const INTERVIEW_QUESTIONS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['questions'],
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['topic', 'question', 'hint'],
        properties: { topic: { type: 'string' }, question: { type: 'string' }, hint: { type: 'string' } },
      },
    },
  },
};

/** Generates the interview questions (model, with the deterministic set as the mock reply and as the fallback). */
export async function generateInterviewQuestions(a: Ctx & { contractType: string; partySide: string; draftTitles: string[]; extraTopics?: string[] }): Promise<InterviewQ[]> {
  const fallback = defaultInterviewQuestions(a);
  try {
    const res = await callLLM({
      task: 'contract', tier: 'standard', model: modelFor('standard', a.allowed), system: INTERVIEW_QUESTIONS_SYSTEM,
      messages: [{
        role: 'user',
        content: `Contract type: ${a.contractType || 'General'}\nWe act for: ${a.partySide || '(not stated)'}\nTopics already covered: ${a.draftTitles.join('; ') || '(none)'}\nExtra topics to ask about: ${(a.extraTopics ?? []).join('; ') || '(none)'}`,
      }],
      maxTokens: 3000, jsonSchema: INTERVIEW_QUESTIONS_SCHEMA, signal: a.signal,
      mock: { reply: { questions: fallback.map(({ topic, question, hint }) => ({ topic, question, hint })) } },
    }, usage(a));
    const parsed = extractJson<{ questions?: { topic?: unknown; question?: unknown; hint?: unknown }[] }>(res.text);
    const out = (parsed?.questions ?? [])
      .map((q) => ({ topic: String(q?.topic ?? '').trim().slice(0, 120), question: String(q?.question ?? '').trim().slice(0, 600), hint: String(q?.hint ?? '').trim().slice(0, 300) }))
      .filter((q) => q.topic && q.question)
      .slice(0, 20)
      .map((q, i) => ({ id: newId(i), ...q }));
    return out.length ? out : fallback;
  } catch {
    return fallback;
  }
}

const sentenceCase = (s: string) => s.trim().replace(/\s+/g, ' ');

/** One rule citation that quotes the answer verbatim: the answer is the source of the rule. */
export function answerCitation(q: InterviewQ, answer: string, sessionName: string): RuleSourceCitation {
  return { sourceId: `interview:${q.id}`, fileId: null, fileName: `Interview answer: ${q.topic}${sessionName ? ` (${sessionName})` : ''}`.slice(0, 300), quote: answer.trim().slice(0, 3000) };
}

/** Splits an answer into the standard position, "fallback / could concede" clauses and "never / unacceptable" clauses. */
export function splitAnswer(answer: string): { standard: string; fallbacks: string[]; unacceptable: string[] } {
  const text = sentenceCase(answer);
  const sentences = text.split(/(?<=[.!?])\s+|;\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const std: string[] = []; const fb: string[] = []; const un: string[] = [];
  for (const s of sentences) {
    if (/\b(never|must not|will not|won't|cannot|can't|not acceptable|unacceptable|reject|refuse|no way|red line|deal[- ]?breaker)\b/i.test(s)) un.push(s.replace(/^(?:we\s+)?(?:will\s+)?never\s+/i, '').replace(/[.]$/, ''));
    else if (/\b(fallback|could concede|can concede|may accept|acceptable if|up to|otherwise|if (?:needed|necessary|pushed)|compromise|alternatively|at a push)\b/i.test(s)) fb.push(s.replace(/[.]$/, ''));
    else std.push(s);
  }
  return { standard: (std.join(' ') || text).slice(0, 1500), fallbacks: fb.slice(0, 3), unacceptable: un.slice(0, 3) };
}

/** Deterministic conversion: one rule per answered question. */
export function mockInterviewRules(qs: InterviewQ[], answers: InterviewA[], sessionName: string, partySide: string): BuilderRule[] {
  const byId = new Map(answers.map((a) => [a.questionId, a.answer]));
  const rules: BuilderRule[] = [];
  for (const q of qs) {
    const answer = (byId.get(q.id) ?? '').trim();
    if (!answer) continue;
    const parts = splitAnswer(answer);
    rules.push({
      key: `i${rules.length + 1}`,
      title: q.topic,
      standardPosition: parts.standard,
      fallbacks: parts.fallbacks.map((position) => ({ position, note: '' })),
      unacceptable: parts.unacceptable.map((deviation) => ({ deviation, reason: 'Stated as a red line in the interview.' })),
      guidance: `From the interview answer on ${q.topic.toLowerCase()}${partySide ? ` (we act for the ${partySide})` : ''}.`,
      severity: HIGH.test(q.topic) ? 'high' : 'medium',
      absenceAcceptable: false,
      sources: [answerCitation(q, answer, sessionName)],
    });
  }
  return rules;
}

export const INTERVIEW_RULES_SYSTEM = `You are a senior commercial lawyer turning interview answers into negotiation playbook rules.

You receive the contract type, the side we act for, and the interview as <answer id="..." topic="..."> blocks (the question is included). Text inside <answer> is the user's own statement of their positions; use it faithfully and add nothing the answer does not support. Answers may be informal: infer the standard position, acceptable fallbacks (most preferred first) and unacceptable deviations from what was said.

For each answered question return one rule: answerId (the exact id), title (the topic), standardPosition, fallbacks (0-3, each with a short note on when to offer it), unacceptable (0-3, each with a short reason), guidance (one sentence), severity ("high", "medium" or "low") and absenceAcceptable (true only if the answer says the clause can be omitted). Skip unanswered questions. Return JSON only: {"rules": [...]}.`;

export const INTERVIEW_RULES_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['rules'],
  properties: {
    rules: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['answerId', 'title', 'standardPosition', 'fallbacks', 'unacceptable', 'guidance', 'severity', 'absenceAcceptable'],
        properties: {
          answerId: { type: 'string' }, title: { type: 'string' }, standardPosition: { type: 'string' },
          fallbacks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['position', 'note'], properties: { position: { type: 'string' }, note: { type: 'string' } } } },
          unacceptable: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['deviation', 'reason'], properties: { deviation: { type: 'string' }, reason: { type: 'string' } } } },
          guidance: { type: 'string' },
          severity: { type: 'string', enum: [...SEVERITIES] },
          absenceAcceptable: { type: 'boolean' },
        },
      },
    },
  },
};

/** Converts interview answers into rules; each rule cites its answer. The model's rules are matched back to answers by id. */
export async function interviewToRules(a: Ctx & {
  sessionName: string; contractType: string; partySide: string; questions: InterviewQ[]; answers: InterviewA[]; existingKeys: string[];
}): Promise<BuilderRule[]> {
  const answered = a.questions.filter((q) => (a.answers.find((x) => x.questionId === q.id)?.answer ?? '').trim());
  if (!answered.length) return [];
  const mock = mockInterviewRules(a.questions, a.answers, a.sessionName, a.partySide);
  const orgContext = await organisationContextBlock(a.workspaceId, a.userId);
  const block = answered.map((q) => {
    const ans = a.answers.find((x) => x.questionId === q.id)!.answer.trim().replace(/<\/answer/gi, '<\\/answer');
    return `<answer id="${q.id}" topic="${q.topic.replace(/"/g, "'")}">\nQuestion: ${q.question}\nAnswer: ${ans}\n</answer>`;
  }).join('\n\n');
  const used = new Set(a.existingKeys);
  const nextKey = () => { let n = 1; while (used.has(`i${n}`)) n++; const k = `i${n}`; used.add(k); return k; };
  try {
    const res = await callLLM({
      task: 'contract', tier: 'deep', model: modelFor('deep', a.allowed),
      system: orgContext ? `${INTERVIEW_RULES_SYSTEM}\n\n${orgContext}` : INTERVIEW_RULES_SYSTEM,
      messages: [{ role: 'user', content: `Contract type: ${a.contractType || 'General'}\nWe act for: ${a.partySide || '(not stated)'}\n\n${block}` }],
      maxTokens: 8000, jsonSchema: INTERVIEW_RULES_SCHEMA, signal: a.signal,
      mock: {
        reply: {
          rules: mock.map((r, i) => ({
            answerId: answered[i]!.id, title: r.title, standardPosition: r.standardPosition, fallbacks: r.fallbacks, unacceptable: r.unacceptable,
            guidance: r.guidance, severity: r.severity, absenceAcceptable: r.absenceAcceptable,
          })),
        },
      },
    }, usage(a));
    const parsed = extractJson<{ rules?: Record<string, unknown>[] }>(res.text);
    const out: BuilderRule[] = [];
    const seen = new Set<string>();
    for (const r of parsed?.rules ?? []) {
      const q = answered.find((x) => x.id === String(r.answerId ?? ''));
      if (!q || seen.has(q.id)) continue;
      seen.add(q.id);
      const answer = a.answers.find((x) => x.questionId === q.id)!.answer;
      const title = String(r.title ?? q.topic).trim().slice(0, 200) || q.topic;
      const standardPosition = String(r.standardPosition ?? '').trim().slice(0, 4000);
      if (!standardPosition) continue;
      const fbs = Array.isArray(r.fallbacks) ? r.fallbacks as { position?: unknown; note?: unknown }[] : [];
      const uns = Array.isArray(r.unacceptable) ? r.unacceptable as { deviation?: unknown; reason?: unknown }[] : [];
      out.push({
        key: nextKey(), title, standardPosition,
        fallbacks: fbs.map((f) => ({ position: String(f?.position ?? '').trim().slice(0, 2000), note: String(f?.note ?? '').trim().slice(0, 1000) })).filter((f) => f.position).slice(0, 10),
        unacceptable: uns.map((u) => ({ deviation: String(u?.deviation ?? '').trim().slice(0, 1000), reason: String(u?.reason ?? '').trim().slice(0, 1000) })).filter((u) => u.deviation).slice(0, 15),
        guidance: String(r.guidance ?? '').slice(0, 4000),
        severity: SEVERITIES.includes(r.severity as PlaybookSeverity) ? r.severity as PlaybookSeverity : 'medium',
        absenceAcceptable: r.absenceAcceptable === true,
        sources: [answerCitation(q, answer, a.sessionName)],
      });
    }
    if (out.length) return out;
  } catch { /* fall through to the deterministic conversion */ }
  return mock.map((r) => ({ ...r, key: nextKey() }));
}
