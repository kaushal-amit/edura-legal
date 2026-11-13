// Phase 14 — M: client-email mode. Turns an answer, draft, agent output, research memo or finding into a client-ready
// email: plain language, no internal reasoning, citation markers converted to document references, the user's
// sign-off, and no "[Name]" placeholders when the client is known.
import type { Citation } from '@edura/shared';
import { loadSettings } from './context.js';
import { extractJson } from './json.js';
import { callLLM } from './llm/index.js';
import { modelFor } from './routing.js';

export interface ClientEmailInput {
  workspaceId: string;
  userId: string;
  title: string;
  markdown: string;
  citations: Citation[];
  senderName: string;
  /** Final sign-off block, e.g. "Kind regards,\nJane Doe". */
  signOff: string;
  recipientName?: string | null;
  clientName?: string | null;
  matterName?: string | null;
  matterId?: string | null;
}

export interface ClientEmailResult {
  subject: string;
  body: string;
  references: string[];
}

/** "Master Services Agreement.pdf" + page 4 → "Master Services Agreement, p. 4". */
export function citationReferenceLabel(c: Citation): string {
  if (c.target.kind === 'file') {
    const name = c.target.fileName.replace(/\.(pdf|docx?|txt|md|rtf|xlsx?|pptx?|eml|msg|html?)$/i, '').trim() || c.target.fileName;
    return c.target.page ? `${name}, p. ${c.target.page}` : name;
  }
  return c.target.title.trim() || c.target.url;
}

/** The document name alone (one entry per document in "Documents referred to"). */
function documentName(c: Citation): string {
  if (c.target.kind === 'file') return c.target.fileName.replace(/\.(pdf|docx?|txt|md|rtf|xlsx?|pptx?|eml|msg|html?)$/i, '').trim() || c.target.fileName;
  return c.target.title.trim() || c.target.url;
}

/** Headings whose section is internal working, never client-facing. */
const INTERNAL_HEADING = /^(internal|reasoning|working|thinking|analysis notes|notes? to self|method(ology)?|approach|scratch|chain of thought|research steps|plan)\b/i;
const SIGN_OFF = /^(?:kind regards|best regards|warm regards|regards|best wishes|yours sincerely|yours faithfully|sincerely|many thanks|thanks|thank you|best),?$/i;
/** Single lines that are internal notes. */
const INTERNAL_LINE = /^\s*(?:[-*>]\s*)?(?:\*\*|__)?(reasoning|internal( note)?|note to self|thinking|my analysis|working|confidence|verification|tool|step \d+)\s*(?:\*\*|__)?\s*:/i;

/**
 * Removes internal reasoning from model or stored text: <thinking>/<reasoning>/<internal> blocks, sections under
 * headings such as "Reasoning" or "Internal notes", and single "Reasoning: …" lines.
 */
export function stripInternalReasoning(text: string): string {
  let s = text.replace(/<(thinking|reasoning|internal|scratchpad|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<\/?(thinking|reasoning|internal|scratchpad|analysis)\b[^>]*>/gi, '');
  const out: string[] = [];
  let skipLevel = 0;
  for (const line of s.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (h) {
      const level = h[1]!.length;
      if (skipLevel && level <= skipLevel) skipLevel = 0;
      if (!skipLevel && INTERNAL_HEADING.test(h[2]!.replace(/[*_`]/g, '').trim())) { skipLevel = level; continue; }
    }
    // A sign-off ends an internal section that has no closing heading, so it is never dropped with it.
    if (skipLevel && SIGN_OFF.test(line.trim())) skipLevel = 0;
    if (skipLevel) continue;
    if (INTERNAL_LINE.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

/** [[c:n]] markers → " (Document, p. 4)"; markers without a citation disappear. Adjacent duplicates collapse. */
export function citationsToReferences(text: string, citations: Citation[]): string {
  const byIndex = new Map(citations.map((c) => [c.index, citationReferenceLabel(c)]));
  return text
    .replace(/(?:\s*\[\[c:\d+\]\])+/g, (run) => {
      const labels = [...new Set([...run.matchAll(/\[\[c:(\d+)\]\]/g)].map((m) => byIndex.get(Number(m[1]))).filter((x): x is string => !!x))];
      return labels.length ? ` (${labels.join('; ')})` : '';
    });
}

/** Markdown → plain text an email client shows as written (lists keep "- ", tables become lines). */
export function markdownToPlainText(md: string): string {
  const lines: string[] = [];
  let inFence = false;
  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) { inFence = !inFence; continue; }
    let line = raw;
    if (!inFence) {
      if (/^\s*\|?\s*:?-{3,}/.test(line) && line.includes('-') && /^[\s|:-]+$/.test(line)) continue; // table divider
      if (/^\s*\|.*\|\s*$/.test(line)) line = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).filter(Boolean).join(' – ');
      line = line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^(\s*)[*+]\s+/, '$1- ')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1$2')
        .replace(/(^|[^_\w])_(?!\s)(.+?)_(?!\w)/g, '$1$2')
        .replace(/~~(.+?)~~/g, '$1')
        .replace(/`([^`]+)`/g, '$1');
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) continue; // horizontal rule
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const PLACEHOLDER = /\[(?:client(?:'s)?\s*name|client|recipient(?:'s)?\s*name|recipient|name|first name|contact(?: name)?|addressee)\]/gi;
const SENDER_PLACEHOLDER = /\[(?:your\s*name|sender(?:'s)?\s*name|lawyer(?:'s)?\s*name|signature|your title|title|firm(?: name)?)\]/gi;

/** Final cleanup applied to every generated email (model or mock): no markers, no placeholders, no internal notes. */
export function sanitizeClientEmailText(text: string, opts: { recipient: string | null; sender: string }): string {
  let s = stripInternalReasoning(text);
  s = s.replace(/\[\[c:\d+\]\]/g, '').replace(/\s*\[(\d{1,3})(?:[,–-]\s*\d{1,3})*\](?!\()/g, '');
  s = s.replace(PLACEHOLDER, opts.recipient ?? '').replace(SENDER_PLACEHOLDER, opts.sender);
  s = s.replace(/\(mock\)\s*/g, '');
  return markdownToPlainText(s).replace(/[ \t]+([,.;:])/g, '$1').replace(/ {2,}/g, ' ');
}

function greetingFor(recipient: string | null): string {
  return recipient ? `Dear ${recipient},` : 'Hello,';
}

/** Deterministic email used by the mock model (and as the shape the real model is asked for). */
export function mockClientEmail(input: ClientEmailInput, source: string, recipient: string | null): { subject: string; greeting: string; paragraphs: string[] } {
  const plain = markdownToPlainText(source);
  const paragraphs = plain.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).slice(0, 12);
  const topic = input.title.trim() || input.matterName?.trim() || 'your question';
  return {
    subject: input.matterName ? `${input.matterName}: ${topic}`.slice(0, 200) : topic.slice(0, 200),
    greeting: greetingFor(recipient),
    paragraphs: [`Following up on ${topic.replace(/\s+/g, ' ')}, here is a summary of our advice.`, ...paragraphs,
      'Please let me know if you would like to discuss any of this.'],
  };
}

const SYSTEM = [
  'You turn a lawyer\'s internal work product into an email to the client.',
  'Rules:',
  '- Plain language a business reader understands. Short paragraphs. No legal jargon unless needed, then explain it.',
  '- Never include internal reasoning, working notes, confidence levels, tool use, research steps or drafting comments.',
  '- Never use citation markers or bracketed numbers. When the source cites a document, refer to it by the name given in brackets, e.g. "(Master Services Agreement, p. 4)".',
  '- Never use placeholders such as [Name] or [Client]. Use the recipient name given; if none is given, greet with "Hello,".',
  '- Do not add a sign-off or signature: it is appended separately.',
  '- Write in the language of the source text.',
  'Reply with JSON: {"subject": string, "greeting": string, "paragraphs": string[]}.',
].join('\n');

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['subject', 'greeting', 'paragraphs'],
  properties: { subject: { type: 'string' }, greeting: { type: 'string' }, paragraphs: { type: 'array', items: { type: 'string' } } },
};

/** Drafts the client email (standard tier, structured output) and cleans the result. */
export async function draftClientEmail(input: ClientEmailInput): Promise<ClientEmailResult> {
  const recipient = input.recipientName?.trim() || input.clientName?.trim() || null;
  const cleaned = stripInternalReasoning(input.markdown);
  const withRefs = citationsToReferences(cleaned, input.citations);
  const cited = new Set([...cleaned.matchAll(/\[\[c:(\d+)\]\]/g)].map((m) => Number(m[1])));
  const references = [...new Set(input.citations.filter((c) => cited.has(c.index)).map(documentName))];
  const mock = mockClientEmail(input, withRefs, recipient);
  const settings = await loadSettings(input.workspaceId).catch(() => null);
  const res = await callLLM({
    task: 'draft', tier: 'standard', model: modelFor('standard', settings?.allowedModelTiers),
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: `Recipient name: ${recipient ?? '(unknown)'}\n${input.matterName ? `Matter: ${input.matterName}\n` : ''}Topic: ${input.title || '(none)'}\n\n<source>\n${withRefs.slice(0, 60_000)}\n</source>`,
    }],
    maxTokens: 3000,
    jsonSchema: SCHEMA,
    mock: { reply: mock },
  }, { workspaceId: input.workspaceId, userId: input.userId, feature: 'client_email', matterId: input.matterId ?? null });
  const parsed = extractJson<{ subject?: unknown; greeting?: unknown; paragraphs?: unknown }>(res.text);
  const subject = typeof parsed?.subject === 'string' && parsed.subject.trim() ? parsed.subject : mock.subject;
  const greeting = typeof parsed?.greeting === 'string' && parsed.greeting.trim() ? parsed.greeting : mock.greeting;
  const paragraphs = Array.isArray(parsed?.paragraphs) && parsed.paragraphs.length
    ? parsed.paragraphs.filter((p): p is string => typeof p === 'string') : mock.paragraphs;
  const opts = { recipient, sender: input.senderName };
  const body = [
    sanitizeClientEmailText(greeting, opts).replace(/^Dear\s*,/, 'Hello,'),
    ...paragraphs.map((p) => sanitizeClientEmailText(p, opts)).filter(Boolean),
    references.length ? `Documents referred to:\n${references.map((r) => `- ${r}`).join('\n')}` : '',
    input.signOff.trim(),
  ].filter(Boolean).join('\n\n');
  return { subject: sanitizeClientEmailText(subject, opts).replace(/\n+/g, ' ').slice(0, 300), body, references };
}

/** "Kind regards,\n<name>" when the user has not saved a sign-off. */
export function defaultSignOff(name: string): string {
  return `Kind regards,\n${name}`;
}
