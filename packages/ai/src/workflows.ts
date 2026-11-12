import { WorkflowDefinitionSchema, type WorkflowDefinition } from '@edura/shared';
import { extractJson } from './json.js';
import { callLLM } from './llm/index.js';
import { WORKFLOW_SYSTEM_P8 } from './workflows-p8/guide.js'; // Phase 8 — F: new step types
import { modelFor } from './routing.js';

export interface SystemWorkflow { name: string; description: string; category: string; definition: WorkflowDefinition }

const def = (d: Omit<WorkflowDefinition, 'acceptedFileTypes' | 'modelTier'> & Partial<WorkflowDefinition>): WorkflowDefinition =>
  WorkflowDefinitionSchema.parse({ modelTier: 'standard', acceptedFileTypes: ['pdf', 'docx'], ...d });

/** Built-in workflows, upserted by the API on boot (matched on name). */
export const SYSTEM_WORKFLOWS: SystemWorkflow[] = [
  {
    name: 'NDA Review',
    category: 'Transactional',
    description: 'Review a non-disclosure agreement against market-standard positions and produce an issues list with suggested redlines.',
    definition: def({
      maxFiles: 5,
      steps: [
        { id: 'perspective', type: 'input', title: 'Your side and priorities', prompt: 'Which party do you act for (discloser, recipient or mutual), and are there any non-standard priorities (e.g. strict non-solicit, short term)?', accept: 'text' },
        { id: 'extract', type: 'grid', title: 'Extract key NDA terms', columns: [
          { title: 'Mutuality', prompt: 'Is the NDA mutual or one-way, and who is the disclosing party?', type: 'classification', options: ['Mutual', 'One-way (we disclose)', 'One-way (we receive)'] },
          { title: 'Definition of Confidential Information', prompt: 'How is Confidential Information defined? Does it require marking?', type: 'text' },
          { title: 'Standard exclusions', prompt: 'Does it contain the standard exclusions (public, already known, independently developed, received from a third party)?', type: 'yes_no' },
          { title: 'Term', prompt: 'How long do the confidentiality obligations last after termination or disclosure?', type: 'text' },
          { title: 'Non-solicitation', prompt: 'Is there a non-solicitation or non-hire covenant?', type: 'yes_no' },
          { title: 'Governing law', prompt: 'Which law governs and which courts have jurisdiction?', type: 'text' },
          { title: 'Residuals clause', prompt: 'Is there a residuals clause permitting use of retained information?', type: 'yes_no' },
        ] },
        { id: 'issues', type: 'llm', title: 'Identify issues against market standard', modelTier: 'standard', prompt: 'Acting for the party described in {{inputs.perspective}}, compare each extracted term with market-standard NDA positions. For each deviation give: the clause, why it matters, risk rating (High/Medium/Low) and a recommended position. Cite the NDA text for every term discussed.' },
        { id: 'draft', type: 'draft', title: 'Issues list and redline suggestions', prompt: 'Produce an NDA issues list as a table (Clause | Issue | Risk | Recommended change), followed by proposed replacement wording for the High-risk items. Start with a three-sentence executive summary.' },
      ],
    }),
  },
  {
    name: 'MSA Issues List',
    category: 'Transactional',
    description: 'Analyse a master services agreement and produce a prioritised negotiation issues list from your client\'s perspective.',
    definition: def({
      modelTier: 'deep',
      maxFiles: 10,
      steps: [
        { id: 'perspective', type: 'input', title: 'Client and deal context', prompt: 'Who is your client (customer or supplier), what services are being procured, and what are the commercial priorities?', accept: 'text' },
        { id: 'liability', type: 'retrieve', title: 'Find liability and indemnity provisions', query: 'limitation of liability cap exclusions consequential damages indemnity', sources: [] },
        { id: 'term', type: 'retrieve', title: 'Find term, termination and service-level provisions', query: 'term termination for convenience cause service levels service credits', sources: [] },
        { id: 'ip-data', type: 'retrieve', title: 'Find IP, data protection and confidentiality provisions', query: 'intellectual property ownership license data protection personal data confidentiality security', sources: [] },
        { id: 'analysis', type: 'llm', title: 'Assess each risk area', modelTier: 'deep', prompt: 'For the client described in {{inputs.perspective}}, assess liability, indemnities, termination, service levels, IP, data protection, payment and change control. For each, state the current position (with citations), the risk to the client and the recommended negotiation position.' },
        { id: 'review', type: 'checkpoint', title: 'Partner review of the analysis', instructions: 'Review the risk assessment. Confirm priorities or note any positions the client has already conceded.' },
        { id: 'draft', type: 'draft', title: 'Issues list', prompt: 'Produce a negotiation issues list as a table with columns: # | Clause | Current position | Issue | Priority (1-3) | Proposed position. Order by priority. Precede it with a short executive summary of the five most important issues.' },
      ],
    }),
  },
  {
    name: 'Due Diligence Review Grid',
    category: 'Corporate',
    description: 'Extract change-of-control, assignment, termination and other key terms across a data room and summarise red flags.',
    definition: def({
      modelTier: 'standard',
      acceptedFileTypes: ['pdf', 'docx', 'xlsx', 'eml'],
      steps: [
        { id: 'deal', type: 'input', title: 'Transaction details', prompt: 'Describe the transaction (share or asset deal, target, buyer) and any specific diligence concerns.', accept: 'text' },
        { id: 'grid', type: 'grid', title: 'Contract review grid', columns: [
          { title: 'Counterparty', prompt: 'Who is the counterparty to the target in this contract?', type: 'text' },
          { title: 'Contract type', prompt: 'What type of contract is this?', type: 'classification', options: ['Customer', 'Supplier', 'License', 'Lease', 'Employment', 'Financing', 'Other'] },
          { title: 'Change of control', prompt: 'Does a change of control of the target trigger consent, notice or termination rights?', type: 'yes_no' },
          { title: 'Assignment restriction', prompt: 'Is assignment restricted without the counterparty\'s consent?', type: 'yes_no' },
          { title: 'Exclusivity / non-compete', prompt: 'Does the contract contain exclusivity, non-compete or most-favoured-nation obligations binding the target?', type: 'yes_no' },
          { title: 'Expiry date', prompt: 'When does the contract expire or next renew?', type: 'date' },
          { title: 'Termination for convenience', prompt: 'Can the counterparty terminate for convenience, and on what notice?', type: 'text' },
        ] },
        { id: 'flags', type: 'llm', title: 'Identify red flags', modelTier: 'standard', prompt: 'Using the grid, identify the contracts that pose transaction risk for the deal described in {{inputs.deal}} (consents needed, termination risk, restrictive covenants). Group by severity and cite the provisions.' },
        { id: 'draft', type: 'draft', title: 'Diligence summary', prompt: 'Write a due-diligence summary: executive summary, a table of contracts requiring consent or notice, other red flags, and recommended conditions precedent or indemnities.' },
      ],
    }),
  },
  {
    name: 'Contract Summary',
    category: 'Transactional',
    description: 'A concise, cited summary of a contract\'s parties, term, economics, key obligations and risk points.',
    definition: def({
      modelTier: 'standard',
      maxFiles: 3,
      steps: [
        { id: 'key-terms', type: 'retrieve', title: 'Find the key commercial terms', query: 'parties term fees payment obligations termination liability governing law', sources: [] },
        { id: 'summary', type: 'llm', title: 'Summarise key terms', modelTier: 'standard', prompt: 'Summarise the contract: parties, purpose, term and renewal, fees and payment, key obligations of each party, termination rights, liability and indemnities, governing law and dispute resolution. Cite each point.' },
        { id: 'draft', type: 'draft', title: 'Contract summary', prompt: 'Produce a one-to-two page contract summary with a key-terms table (Term | Position | Clause) and a short "Points to note" list highlighting anything unusual or onerous.' },
      ],
    }),
  },
  {
    name: 'Legal Research Memo',
    category: 'Litigation',
    description: 'Research a legal question across your documents and public sources and draft an objective research memorandum.',
    definition: def({
      modelTier: 'deep',
      steps: [
        { id: 'question', type: 'input', title: 'Question presented', prompt: 'State the legal question, the jurisdiction and the key facts.', accept: 'text' },
        { id: 'law', type: 'retrieve', title: 'Research primary authority', query: '{{inputs.question}}', sources: ['courtlistener', 'ecfr', 'eurlex', 'uk_legislation'] },
        { id: 'facts', type: 'retrieve', title: 'Find relevant facts in the documents', query: '{{inputs.question}}', sources: [] },
        { id: 'analysis', type: 'llm', title: 'Analyse the authorities', modelTier: 'deep', prompt: 'Apply the retrieved authorities to the facts. Identify the governing rules, how they apply, the strongest counter-arguments and any gaps in the research. Only rely on authorities that were retrieved, and cite them.' },
        { id: 'draft', type: 'draft', title: 'Research memorandum', prompt: 'Write an objective legal memorandum with the headings: Question Presented, Short Answer, Facts, Discussion, Conclusion. Cite authorities and facts throughout and flag any open research points.', template: 'MEMORANDUM\nTo: [ ]\nFrom: [ ]\nDate: [ ]\nRe: [ ]\n\nQuestion Presented\nShort Answer\nFacts\nDiscussion\nConclusion' },
      ],
    }),
  },
  {
    name: 'Deposition Outline',
    category: 'Litigation',
    description: 'Build a topic-by-topic deposition outline for a witness from the case documents, with exhibit references.',
    definition: def({
      modelTier: 'deep',
      acceptedFileTypes: ['pdf', 'docx', 'eml', 'msg', 'txt'],
      steps: [
        { id: 'witness', type: 'input', title: 'Witness and objectives', prompt: 'Who is the witness, what is their role, and what are the objectives of the deposition (admissions sought, topics to lock down)?', accept: 'text' },
        { id: 'docs', type: 'retrieve', title: 'Find documents involving the witness', query: '{{inputs.witness}}', sources: [] },
        { id: 'timeline', type: 'llm', title: 'Build a chronology', modelTier: 'standard', prompt: 'Build a chronology of events involving the witness from the retrieved documents, citing each entry, and note inconsistencies between documents.' },
        { id: 'review', type: 'checkpoint', title: 'Review chronology and topics', instructions: 'Review the chronology. Add any topics, documents or themes the outline must cover.' },
        { id: 'draft', type: 'draft', title: 'Deposition outline', prompt: 'Draft a deposition outline organised by topic. For each topic give the goal, a sequence of open then leading questions, and the documents (with citations) to use as exhibits. End with a list of key admissions to obtain.' },
      ],
    }),
  },
  {
    name: 'Regulatory Change Memo',
    category: 'Regulatory',
    description: 'Explain a new or amended regulation, who it affects and what the client must do, citing the official text.',
    definition: def({
      modelTier: 'deep',
      steps: [
        { id: 'regulation', type: 'input', title: 'Regulation and client', prompt: 'Which regulation or rule change (name, number or topic) and which client or business is affected?', accept: 'text' },
        { id: 'text', type: 'retrieve', title: 'Retrieve the official text', query: '{{inputs.regulation}}', sources: ['ecfr', 'eurlex', 'uk_legislation', 'edgar'] },
        { id: 'policies', type: 'retrieve', title: 'Find affected internal policies or contracts', query: '{{inputs.regulation}} compliance obligations policy', sources: [] },
        { id: 'impact', type: 'llm', title: 'Impact analysis', modelTier: 'deep', prompt: 'Explain what changed, who is in scope, effective dates and transition periods, and the concrete obligations for the client in {{inputs.regulation}}. Map obligations to any affected internal documents. Cite the official text.' },
        { id: 'draft', type: 'draft', title: 'Regulatory change memo', prompt: 'Write a memo: Summary, What Changed, Scope and Timing, Impact on the Client, Action Items (table: Action | Owner | Deadline), Open Questions.' },
      ],
    }),
  },
  {
    name: 'Client Alert',
    category: 'Knowledge',
    description: 'Draft a client-ready alert on a legal development with practical takeaways.',
    definition: def({
      modelTier: 'standard',
      steps: [
        { id: 'topic', type: 'input', title: 'Development and audience', prompt: 'What is the development (case, statute, regulation, enforcement action) and who is the audience?', accept: 'text' },
        { id: 'sources', type: 'retrieve', title: 'Research the development', query: '{{inputs.topic}}', sources: ['courtlistener', 'eurlex', 'ecfr', 'uk_legislation', 'web'] },
        { id: 'takeaways', type: 'llm', title: 'Identify practical takeaways', modelTier: 'standard', prompt: 'Identify what happened, why it matters for the audience in {{inputs.topic}}, and three to five practical takeaways. Cite the sources.' },
        { id: 'draft', type: 'draft', title: 'Client alert', prompt: 'Write a client alert of about 600-900 words: headline, one-paragraph summary, Background, Key Points, What This Means for You, Next Steps. Plain English, no unsupported statements.' },
      ],
    }),
  },
  {
    name: 'Lease Abstract',
    category: 'Real Estate',
    description: 'Abstract the key economic and legal terms of commercial leases into a review grid and summary.',
    definition: def({
      modelTier: 'standard',
      steps: [
        { id: 'grid', type: 'grid', title: 'Lease abstract grid', columns: [
          { title: 'Landlord', prompt: 'Who is the landlord?', type: 'text' },
          { title: 'Tenant', prompt: 'Who is the tenant?', type: 'text' },
          { title: 'Premises', prompt: 'What premises are let (address, floor, area)?', type: 'text' },
          { title: 'Commencement date', prompt: 'What is the term commencement date?', type: 'date' },
          { title: 'Expiry date', prompt: 'When does the term expire?', type: 'date' },
          { title: 'Annual rent', prompt: 'What is the initial annual rent?', type: 'currency' },
          { title: 'Break option', prompt: 'Does either party have a break option?', type: 'yes_no' },
          { title: 'Rent review', prompt: 'How and when is rent reviewed?', type: 'text' },
        ] },
        { id: 'draft', type: 'draft', title: 'Portfolio summary', prompt: 'Summarise the lease portfolio: upcoming expiries and breaks in the next 24 months, rent exposure, and unusual terms. Include a table of critical dates.' },
      ],
    }),
  },
];

function fallbackWorkflow(description: string): WorkflowDefinition {
  const topic = description.replace(/\s+/g, ' ').trim().slice(0, 300);
  return def({
    steps: [
      { id: 'context', type: 'input', title: 'Matter context', prompt: 'Provide the background, the client and the desired outcome.', accept: 'text' },
      { id: 'research', type: 'retrieve', title: 'Find relevant material', query: topic, sources: [] },
      { id: 'analysis', type: 'llm', title: 'Analyse', prompt: `Analyse the retrieved material for this task: ${topic}. Cite every point.`, modelTier: 'standard' },
      { id: 'review', type: 'checkpoint', title: 'Review analysis', instructions: 'Review the analysis before the deliverable is drafted.' },
      { id: 'draft', type: 'draft', title: 'Deliverable', prompt: `Prepare the deliverable for: ${topic}` },
    ],
  });
}

/** Draft a workflow definition from a plain-language description (validated against WorkflowDefinitionSchema). */
export async function draftWorkflow(description: string): Promise<WorkflowDefinition> {
  try {
    const res = await callLLM({
      task: 'workflow_draft', tier: 'deep', model: modelFor('deep'), system: WORKFLOW_SYSTEM_P8,
      messages: [{ role: 'user', content: `Design a workflow for:\n${description}` }], maxTokens: 6000, mock: { query: description },
    }, { feature: 'workflow' });
    const raw = extractJson<Record<string, unknown>>(res.text);
    if (raw) {
      const steps = Array.isArray(raw.steps) ? raw.steps : [];
      const seen = new Set<string>();
      raw.steps = steps.map((s: Record<string, unknown>, i: number) => {
        let id = String(s.id ?? `step-${i + 1}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || `step-${i + 1}`;
        while (seen.has(id)) id = `${id}-${i + 1}`;
        seen.add(id);
        return { ...s, id };
      });
      const parsed = WorkflowDefinitionSchema.safeParse(raw);
      if (parsed.success) return parsed.data;
      // Keep only the valid steps if some are malformed.
      const valid = WorkflowDefinitionSchema.safeParse({ ...raw, steps: (raw.steps as unknown[]).filter((s) => WorkflowDefinitionSchema.shape.steps.element.safeParse(s).success) });
      if (valid.success) return valid.data;
    }
  } catch (err) {
    console.warn('[ai] draftWorkflow failed, using template:', err instanceof Error ? err.message : err);
  }
  return fallbackWorkflow(description);
}
