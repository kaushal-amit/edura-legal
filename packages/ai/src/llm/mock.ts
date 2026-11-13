import { createHash } from 'node:crypto';
import { lexicalVerdict, parseCitables, terms } from '../citations.js';
import type { ChatRequest, ChatResponse, ContentBlockParam, LLMProvider, MessageParam, ToolUse } from './types.js';
import { parseActingFor, partyFramingLine } from '../party-p14.js'; // Phase 14 — P1

export const MOCK_PREFIX = '(mock) ';

/** All text visible in the conversation (strings, text blocks, tool results). */
export function conversationText(messages: MessageParam[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (typeof m.content === 'string') { parts.push(m.content); continue; }
    for (const b of m.content) {
      if (b.type === 'text') parts.push(b.text);
      else if (b.type === 'tool_result') {
        if (typeof b.content === 'string') parts.push(b.content);
        else for (const c of b.content ?? []) if (c.type === 'text') parts.push(c.text);
      }
    }
  }
  return parts.join('\n');
}

function calledTools(messages: MessageParam[]): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant' || typeof m.content === 'string') continue;
    for (const b of m.content) if (b.type === 'tool_use') out.push(b.name);
  }
  return out;
}

function lastUserText(messages: MessageParam[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    const t = m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
    if (t) return t;
  }
  return '';
}

function hashId(s: string): string {
  return 'toolu_mock_' + createHash('sha1').update(s).digest('hex').slice(0, 16);
}

function firstSentence(text: string, max = 220): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(.{20,}?[.;!?])(\s|$)/);
  const s = (m ? m[1]! : clean).trim();
  return s.length > max ? s.slice(0, max).replace(/\s+\S*$/, '') + '…' : s;
}

/** Choose the sentence in `text` that best matches the query terms. */
function bestSentence(text: string, query: string, max = 240): string {
  const q = new Set(terms(query));
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.;!?])\s+/).filter((s) => s.length > 15);
  if (!sentences.length) return firstSentence(text, max);
  let best = sentences[0]!; let score = -1;
  for (const s of sentences) {
    const sc = terms(s).filter((t) => q.has(t)).length;
    if (sc > score) { score = sc; best = s; }
  }
  return best.length > max ? best.slice(0, max).replace(/\s+\S*$/, '') + '…' : best;
}

function titleCase(s: string): string {
  return s.replace(/\w\S*/g, (w) => (w.length > 3 ? w[0]!.toUpperCase() + w.slice(1) : w));
}

export function mockTitle(text: string): string {
  const words = text.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(Boolean);
  const drop = new Set(['please', 'can', 'you', 'could', 'would', 'me', 'i', 'the', 'a', 'an', 'what', 'is', 'are', 'help']);
  const kept = words.filter((w, i) => !(i < 3 && drop.has(w.toLowerCase())));
  const t = titleCase(kept.slice(0, 7).join(' '));
  return t || 'New thread';
}

export function wantsKind(query: string): 'draft' | 'plan' | 'answer' {
  const q = query.toLowerCase();
  if (/\b(draft|write|prepare|compose|redline)\b.{0,40}\b(memo|letter|agreement|clause|email|brief|alert|contract|nda|notice|outline|policy)\b/.test(q)) return 'draft';
  if (/\b(plan|step[- ]by[- ]step|multi[- ]step|work ?plan|due diligence|investigate)\b/.test(q)) return 'plan';
  return 'answer';
}

const DOC_TYPES: [RegExp, string][] = [
  [/non[- ]?disclosure|confidentiality agreement|\bnda\b/i, 'Non-disclosure agreement'],
  [/master services|\bmsa\b/i, 'Master services agreement'],
  [/employment agreement|employee|employer/i, 'Employment agreement'],
  [/\blease\b|landlord|tenant/i, 'Lease'],
  [/share purchase|stock purchase|asset purchase|merger/i, 'M&A agreement'],
  [/loan|credit agreement|borrower|lender/i, 'Credit agreement'],
  [/licen[cs]e/i, 'License agreement'],
  [/privacy|personal data|gdpr/i, 'Privacy document'],
  [/court|plaintiff|defendant|motion/i, 'Litigation document'],
  [/agreement|party|parties/i, 'Agreement'],
];
export function mockDocType(text: string): string {
  for (const [re, t] of DOC_TYPES) if (re.test(text)) return t;
  return 'Document';
}

const DATE_RE = /\b(\d{4}-\d{2}-\d{2}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4}|\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})\b/i;
const MONEY_RE = /(?:US\$|USD|EUR|GBP|[$€£])\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|thousand|m|bn|k))?|\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|dollars|euros|pounds)/i;
const NUM_RE = /\b\d+(?:[.,]\d+)?\b/;

/** Deterministic, type-aware grid cell value. */
export function mockCellValue(
  column: { type: string; prompt: string; title?: string; options?: string[] | null },
  passages: { index: number; text: string }[],
): { value: string | null; verdict: 'positive' | 'caution' | 'negative' | 'neutral'; rationale: string } {
  const all = passages.map((p) => p.text).join('\n');
  const q = `${column.title ?? ''} ${column.prompt}`;
  const qTerms = terms(q);
  const ranked = [...passages].sort((a, b) =>
    terms(b.text).filter((t) => qTerms.includes(t)).length - terms(a.text).filter((t) => qTerms.includes(t)).length);
  const top = ranked[0];
  if (!top) {
    return { value: null, verdict: 'caution', rationale: `${MOCK_PREFIX}No relevant passage was found in this document for "${column.title ?? column.prompt}".` };
  }
  const cite = `[[c:${top.index}]]`;
  const evidence = bestSentence(top.text, q);
  const hits = qTerms.filter((t) => all.toLowerCase().includes(t)).length;
  const found = qTerms.length === 0 || hits / qTerms.length >= 0.34;
  let value: string | null;
  let verdict: 'positive' | 'caution' | 'negative' | 'neutral' = 'neutral';
  switch (column.type) {
    case 'yes_no':
      value = found ? 'Yes' : 'No';
      verdict = found ? 'positive' : 'negative';
      break;
    case 'date': {
      const m = (evidence.match(DATE_RE) ?? all.match(DATE_RE))?.[0];
      value = m ? toIsoDate(m) : null;
      verdict = value ? 'neutral' : 'caution';
      break;
    }
    case 'currency': {
      const m = (evidence.match(MONEY_RE) ?? all.match(MONEY_RE))?.[0];
      value = m ? m.trim() : null;
      verdict = value ? 'neutral' : 'caution';
      break;
    }
    case 'number': {
      const m = (evidence.match(NUM_RE) ?? all.match(NUM_RE))?.[0];
      value = m ? m.replace(/,/g, '') : null;
      verdict = value ? 'neutral' : 'caution';
      break;
    }
    case 'classification': {
      const opts = column.options?.length ? column.options : ['Standard', 'Non-standard'];
      const lower = all.toLowerCase();
      const count = (needle: string) => (needle ? lower.split(needle).length - 1 : 0);
      const acronymHits = (o: string) => {
        if (!/^[A-Z]{2,5}$/.test(o)) return 0;
        const re = new RegExp(`\\b${o.split('').map((ch) => `${ch}[a-z]+`).join('\\s+')}\\b`, 'g');
        return (all.match(re) ?? []).length + (all.match(new RegExp(`\\b${o}\\b`, 'g')) ?? []).length;
      };
      let best = opts.find((o) => /^other$/i.test(o)) ?? opts[0]!; let bestN = 0;
      for (const o of opts) {
        const ts = terms(o);
        // every term must appear (min), whole-phrase and acronym matches weigh more
        const n = (ts.length ? Math.min(...ts.map(count)) : 0) + 10 * count(o.toLowerCase()) + 10 * acronymHits(o);
        if (n > bestN) { bestN = n; best = o; }
      }
      value = best;
      break;
    }
    case 'list': {
      const items = ranked.slice(0, 3).map((p) => firstSentence(p.text, 80));
      value = items.join('; ');
      break;
    }
    default:
      value = evidence;
  }
  const rationale = `${MOCK_PREFIX}Based on the passage "${evidence}" ${cite}${value ? `, the answer is ${value}.` : ', no specific value could be extracted.'}`;
  return { value, verdict: value ? verdict : 'caution', rationale };
}

function toIsoDate(s: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
  const d = new Date(s + ' UTC');
  return Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 10);
}

/** Markdown answer that cites the given passages. */
export function mockAnswer(query: string, passages: { index: number; title: string; text: string }[], kind: 'answer' | 'draft' | 'analysis' = 'answer'): string {
  if (passages.length === 0) {
    return `${MOCK_PREFIX}I could not find material in the selected documents or sources that addresses "${query.slice(0, 160)}". ` +
      'The available sources are insufficient to answer reliably; consider adding the relevant documents or enabling a knowledge source.';
  }
  const top = passages.slice(0, 4);
  if (kind === 'draft') {
    const title = mockTitle(query);
    const lines = [
      `# ${title}`,
      '',
      `${MOCK_PREFIX}This draft was generated by the deterministic mock model from the retrieved material.`,
      '',
      '## Background',
      '',
      ...top.slice(0, 2).map((p) => `${firstSentence(p.text)} [[c:${p.index}]]`),
      '',
      '## Key Points',
      '',
      ...top.map((p) => `- **${p.title}:** ${bestSentence(p.text, query)} [[c:${p.index}]]`),
      '',
      '## Recommendations',
      '',
      '1. Review the cited provisions against the client\'s commercial position.',
      '2. Confirm any open points with the counterparty before signature.',
      '',
    ];
    return lines.join('\n');
  }
  const lead = kind === 'analysis' ? 'Analysis' : 'Answer';
  const lines = [
    `${MOCK_PREFIX}**${lead}** based on ${top.length} retrieved passage${top.length === 1 ? '' : 's'}:`,
    '',
    ...top.map((p) => `- **${p.title}** states: "${bestSentence(p.text, query)}" [[c:${p.index}]]`),
    '',
    `In short, the most relevant provision is in ${top[0]!.title} [[c:${top[0]!.index}]].`,
  ];
  return lines.join('\n');
}

function planSteps(task: string): { title: string; detail: string; kind: string }[] {
  const t = task.replace(/\s+/g, ' ').slice(0, 120);
  return [
    { title: 'Gather relevant documents and sources', detail: `Search the selected documents and knowledge sources for: ${t}`, kind: 'retrieve' },
    { title: 'Analyse key provisions', detail: 'Identify and compare the provisions and authorities that bear on the task.', kind: 'analyze' },
    { title: 'Assess risks and open issues', detail: 'Flag deviations, ambiguities and missing information.', kind: 'analyze' },
    { title: 'Prepare the deliverable', detail: 'Draft the final work product with citations to every factual statement.', kind: 'draft' },
  ];
}

function mockColumns(goal: string): unknown[] {
  const cols = [
    { title: 'Document type', prompt: 'What type of document is this?', type: 'classification', options: ['NDA', 'MSA', 'Employment agreement', 'Lease', 'Other'] },
    { title: 'Parties', prompt: 'Who are the parties to this agreement?', type: 'list' },
    { title: 'Effective date', prompt: 'What is the effective date of the agreement?', type: 'date' },
    { title: 'Governing law', prompt: 'Which law governs the agreement?', type: 'text' },
    { title: 'Termination for convenience', prompt: 'Can either party terminate for convenience?', type: 'yes_no' },
    { title: 'Liability cap', prompt: 'What is the cap on liability, if any?', type: 'currency' },
    { title: 'Assignment / change of control', prompt: 'Does the agreement restrict assignment or change of control?', type: 'yes_no' },
  ];
  if (/privacy|data|gdpr/i.test(goal)) cols.splice(4, 0, { title: 'Data processing terms', prompt: 'Does the document contain data-processing obligations?', type: 'yes_no' });
  return cols.slice(0, 7);
}

function mockWorkflow(description: string): unknown {
  const d = description.slice(0, 200);
  return {
    modelTier: 'standard',
    acceptedFileTypes: ['pdf', 'docx'],
    steps: [
      { id: 'inputs', type: 'input', title: 'Describe the matter', prompt: 'Provide any background, the client and the desired outcome.', accept: 'text' },
      { id: 'retrieve', type: 'retrieve', title: 'Find relevant provisions', query: d, sources: [] },
      { id: 'analyze', type: 'llm', title: 'Analyse', prompt: `${MOCK_PREFIX}Analyse the retrieved material for: ${d}`, modelTier: 'standard' },
      { id: 'review', type: 'checkpoint', title: 'Review analysis', instructions: 'Check the analysis before the draft is prepared.' },
      { id: 'draft', type: 'draft', title: 'Prepare deliverable', prompt: `Prepare the deliverable for: ${d}` },
    ],
  };
}

function improve(text: string): string {
  return [
    `${MOCK_PREFIX}${text.trim()}`,
    '',
    'Context: identify the governing jurisdiction, the parties involved and the documents to rely on.',
    'Task: answer precisely, citing the specific clause or authority for every factual statement.',
    'Output: a short summary first, then a structured analysis with headings; flag any assumptions and gaps.',
  ].join('\n');
}

/**
 * Phase 14 — F1: MOCK_LLM_STREAM_DELAY_MS (default 0) spaces out the streamed chunks, so tests can drop the client
 * mid-answer; an aborted request stops at the next chunk, like a real provider.
 */
async function streamOut(text: string, onText?: (d: string) => void, signal?: AbortSignal): Promise<void> {
  if (!onText) return;
  const delay = Math.max(0, Number(process.env.MOCK_LLM_STREAM_DELAY_MS) || 0);
  for (let i = 0; i < text.length; i += 48) {
    if (delay) {
      await new Promise((r) => setTimeout(r, delay));
      if (signal?.aborted) throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    }
    onText(text.slice(i, i + 48));
  }
}

/**
 * Deterministic offline provider. It exercises the full pipeline: it calls the search tools that are
 * offered, then writes output that cites the real retrieved items via [[c:n]] markers.
 */
export class MockProvider implements LLMProvider {
  readonly name = 'mock' as const;

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const convo = conversationText(req.messages);
    const citables = parseCitables(convo);
    const mock = req.mock ?? {};
    const query = String(mock.query ?? lastUserText(req.messages));
    const tools = new Set((req.tools ?? []).map((t) => t.name));
    const called = calledTools(req.messages);
    const toolUses: ToolUse[] = [];
    let text = '';

    // Generic deterministic reply supplied by the caller (Phase 2 modules).
    if (mock.reply !== undefined && !req.tools?.length) {
      text = typeof mock.reply === 'string' ? mock.reply : JSON.stringify(mock.reply);
    } else switch (req.task) {
      case 'assist': {
        const mode = String(mock.mode ?? 'auto');
        const kind = mode === 'auto' ? wantsKind(query) : (mode as 'answer' | 'draft' | 'plan');
        const sources = (mock.sources as string[] | undefined) ?? [];
        if (!called.includes('search_documents') && !called.includes('search_source')) {
          if (tools.has('search_documents')) toolUses.push({ id: hashId(`sd:${query}`), name: 'search_documents', input: { query } });
          if (tools.has('search_source')) for (const s of sources) toolUses.push({ id: hashId(`ss:${s}:${query}`), name: 'search_source', input: { source: s, query } });
        }
        if (!toolUses.length && kind === 'plan' && tools.has('propose_plan') && !called.includes('propose_plan')) {
          toolUses.push({ id: hashId(`plan:${query}`), name: 'propose_plan', input: { title: mockTitle(query), steps: planSteps(query) } });
        }
        if (!toolUses.length && kind === 'draft' && tools.has('start_draft') && !called.includes('start_draft')) {
          text = `${MOCK_PREFIX}I'll prepare a draft based on the retrieved material.`;
          toolUses.push({ id: hashId(`draft:${query}`), name: 'start_draft', input: { title: mockTitle(query) } });
        }
        if (!toolUses.length) {
          text = mockAnswer(query, citables, called.includes('start_draft') ? 'draft' : 'answer');
          // Phase 14 — P1: like a model would, open with the one-line party framing when the prompt carries it.
          const party = parseActingFor(req.systemDynamic ?? '');
          if (party && !called.includes('start_draft')) text = `${MOCK_PREFIX}${partyFramingLine(party)}\n\n${text}`;
          await streamOut(text, req.onText, req.signal);
        } else if (text) {
          await streamOut(text, req.onText, req.signal);
        }
        break;
      }
      case 'draft':
      case 'agent_draft':
      case 'agent_final':
        text = mockAnswer(query, citables, 'draft');
        await streamOut(text, req.onText, req.signal);
        break;
      case 'agent_analyze':
      case 'grid_ask':
        text = mockAnswer(query, citables, req.task === 'agent_analyze' ? 'analysis' : 'answer');
        await streamOut(text, req.onText, req.signal);
        break;
      case 'plan':
        text = JSON.stringify({ title: mockTitle(query), steps: planSteps(query) });
        break;
      case 'grid_columns':
        text = JSON.stringify(mockColumns(String(mock.goal ?? '')));
        break;
      case 'grid_cell': {
        const cell = mockCellValue(mock.column as Parameters<typeof mockCellValue>[0], citables);
        // Phase 14 — P1: a column about "our party" answers from that side.
        const party = parseActingFor(convo);
        text = JSON.stringify(party && party !== 'neutral' && cell && typeof cell === 'object' && 'rationale' in cell
          ? { ...cell, rationale: `${String((cell as { rationale: unknown }).rationale)} (Read for ${party.name}${party.role ? `, ${party.role}` : ''}.)` }
          : cell);
        break;
      }
      case 'workflow_draft':
        text = JSON.stringify(mockWorkflow(query));
        break;
      case 'title':
        text = mockTitle(query);
        break;
      case 'improve':
        text = improve(query);
        break;
      case 'summary': {
        const body = String(mock.text ?? convo);
        text = JSON.stringify({ summary: `${MOCK_PREFIX}${firstSentence(body, 300)}`, docType: mockDocType(body) });
        break;
      }
      case 'verify': {
        const items = (mock.items as { index: number; claim: string; quote: string; source?: string }[] | undefined) ?? [];
        text = JSON.stringify(items.map((it) => {
          const v = lexicalVerdict(it.claim, it.quote, it.source);
          return { index: it.index, verdict: v === 'verified' ? 'supports' : v === 'partial' ? 'partial' : 'unsupported' };
        }));
        break;
      }
    }

    const content: ContentBlockParam[] = [];
    if (text) content.push({ type: 'text', text });
    for (const tu of toolUses) content.push({ type: 'tool_use', id: tu.id, name: tu.name, input: tu.input });
    const inChars = req.system.length + (req.systemDynamic?.length ?? 0) + convo.length;
    return {
      content,
      text,
      toolUses,
      stopReason: toolUses.length ? 'tool_use' : 'end_turn',
      usage: { inputTokens: Math.ceil(inChars / 4), outputTokens: Math.ceil((text.length + JSON.stringify(toolUses).length) / 4) },
      model: `mock:${req.model}`,
    };
  }
}
