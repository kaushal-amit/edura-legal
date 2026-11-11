import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { and, eq, getDb, isNull, matterTemplates, sql, type MatterTemplateDefinition } from '@edura/db';

export interface SystemMatterTemplate { name: string; description: string; practiceArea: string; definition: MatterTemplateDefinition }

/**
 * Built-in matter templates (workspaceId = null). Agent tasks name workflows from @edura/ai SYSTEM_WORKFLOWS
 * ("NDA Review", "MSA Issues List", "Due Diligence Review Grid", "Contract Summary", "Legal Research Memo",
 * "Deposition Outline", "Regulatory Change Memo", "Client Alert", "Lease Abstract").
 */
export const SYSTEM_MATTER_TEMPLATES: SystemMatterTemplate[] = [
  {
    name: 'M&A due diligence',
    practiceArea: 'M&A',
    description: 'Buy-side diligence on a target: scoping, data-room review with an AI review grid, red-flag report and disclosure follow-up.',
    definition: { phases: [
      { id: 'scope', title: 'Scoping', tasks: [
        { id: 'scope-1', title: 'Agree diligence scope, materiality thresholds and timetable', assigneeType: 'user', dueOffsetDays: 2,
          description: 'Confirm with the client which workstreams are in scope (commercial contracts, employment, IP, real estate, litigation, regulatory) and the materiality threshold for reporting.' },
        { id: 'scope-2', title: 'Provide data room access and the LOI / term sheet', assigneeType: 'client', dueOffsetDays: 3,
          description: 'Client to grant data room access and share the signed LOI or term sheet and any seller disclosure letter.' },
        { id: 'scope-3', title: 'Upload data room documents to the matter project', assigneeType: 'user', dueOffsetDays: 4,
          description: 'Export the data room index and upload the documents to the linked Vault project so the agents can review them.' },
      ] },
      { id: 'review', title: 'Document review', tasks: [
        { id: 'review-1', title: 'Run the due diligence review grid', assigneeType: 'agent', workflowName: 'Due Diligence Review Grid', reviewGate: true, dueOffsetDays: 8,
          description: 'Extract change of control, assignment, exclusivity, termination and liability terms across the data room.' },
        { id: 'review-2', title: 'Summarise the top customer and supplier contracts', assigneeType: 'agent', workflowName: 'Contract Summary', reviewGate: true, dueOffsetDays: 10,
          description: 'One-page summaries of the material contracts flagged by the grid.' },
        { id: 'review-3', title: 'Abstract the real estate leases', assigneeType: 'agent', workflowName: 'Lease Abstract', reviewGate: true, dueOffsetDays: 10,
          description: 'Key lease terms, rent, break options and assignment restrictions for each leased site.' },
        { id: 'review-4', title: 'Lawyer review of red-flag items', assigneeType: 'user', dueOffsetDays: 13,
          description: 'Check every red flag surfaced by the grid and summaries against the source documents.' },
      ] },
      { id: 'report', title: 'Reporting', tasks: [
        { id: 'report-1', title: 'Draft the red-flag due diligence report', assigneeType: 'user', reviewGate: true, dueOffsetDays: 16,
          description: 'Executive summary of material issues with recommended SPA protections (indemnities, conditions, price adjustments).' },
        { id: 'report-2', title: 'Send supplemental diligence requests to the seller', assigneeType: 'user', dueOffsetDays: 17,
          description: 'Follow-up questions for gaps found in the review.' },
        { id: 'report-3', title: 'Client sign-off on key issues for negotiation', assigneeType: 'client', dueOffsetDays: 20,
          description: 'Client confirms which issues to raise in the SPA negotiation.' },
      ] },
    ] },
  },
  {
    name: 'Commercial contract negotiation',
    practiceArea: 'Commercial',
    description: 'Negotiate a commercial agreement (MSA, SaaS, supply or NDA): intake, AI issues list, mark-up, negotiation rounds and signature.',
    definition: { phases: [
      { id: 'intake', title: 'Intake', tasks: [
        { id: 'intake-1', title: 'Confirm commercial priorities and fallback positions', assigneeType: 'user', dueOffsetDays: 1,
          description: 'Agree with the client the must-haves, nice-to-haves and walk-away points (liability cap, IP, data, termination, payment).' },
        { id: 'intake-2', title: 'Share the counterparty draft and prior agreements', assigneeType: 'client', dueOffsetDays: 2,
          description: 'Client to provide the latest draft, any existing agreements with this counterparty and the commercial terms agreed.' },
      ] },
      { id: 'review', title: 'Review', tasks: [
        { id: 'review-1', title: 'Produce the MSA issues list', assigneeType: 'agent', workflowName: 'MSA Issues List', reviewGate: true, dueOffsetDays: 4,
          description: 'Prioritised issues list from the client\'s perspective with proposed positions.' },
        { id: 'review-2', title: 'Review the NDA / confidentiality terms', assigneeType: 'agent', workflowName: 'NDA Review', reviewGate: true, dueOffsetDays: 4,
          description: 'Check the confidentiality terms (standalone NDA or the confidentiality clause) against market standard.' },
        { id: 'review-3', title: 'Prepare the mark-up of the draft', assigneeType: 'user', reviewGate: true, dueOffsetDays: 6,
          description: 'Redline reflecting the agreed positions with explanatory comments for the counterparty.' },
      ] },
      { id: 'negotiate', title: 'Negotiation', tasks: [
        { id: 'neg-1', title: 'Negotiate open points with the counterparty', assigneeType: 'user', dueOffsetDays: 12,
          description: 'Run negotiation calls and track concessions in the issues list.' },
        { id: 'neg-2', title: 'Client decision on remaining open points', assigneeType: 'client', dueOffsetDays: 14,
          description: 'Client decides on the points that need a business call.' },
      ] },
      { id: 'close', title: 'Signature', tasks: [
        { id: 'close-1', title: 'Summarise the final agreement for the client', assigneeType: 'agent', workflowName: 'Contract Summary', reviewGate: true, dueOffsetDays: 16,
          description: 'Key terms summary of the agreed form for the client file.' },
        { id: 'close-2', title: 'Arrange execution and circulate the signed copy', assigneeType: 'user', dueOffsetDays: 18,
          description: 'E-signature, dating and distribution of the executed agreement.' },
      ] },
    ] },
  },
  {
    name: 'Litigation: early case assessment',
    practiceArea: 'Litigation',
    description: 'Assess a new dispute in the first weeks: preservation, fact gathering, legal research, exposure analysis and a strategy recommendation.',
    definition: { phases: [
      { id: 'intake', title: 'Intake and preservation', tasks: [
        { id: 'intake-1', title: 'Run conflicts and confirm the engagement', assigneeType: 'user', dueOffsetDays: 1,
          description: 'Clear conflicts for all parties and confirm scope and budget with the client.' },
        { id: 'intake-2', title: 'Issue the litigation hold notice', assigneeType: 'user', reviewGate: true, dueOffsetDays: 2,
          description: 'Send a preservation notice to the custodians identified by the client.' },
        { id: 'intake-3', title: 'Provide pleadings, key correspondence and the custodian list', assigneeType: 'client', dueOffsetDays: 5,
          description: 'Client to share the complaint or claim letter, relevant contracts and correspondence, and who holds documents.' },
      ] },
      { id: 'facts', title: 'Facts and law', tasks: [
        { id: 'facts-1', title: 'Build a chronology from the key documents', assigneeType: 'user', dueOffsetDays: 8,
          description: 'Chronology of events with document references.' },
        { id: 'facts-2', title: 'Research memo on liability and defences', assigneeType: 'agent', workflowName: 'Legal Research Memo', reviewGate: true, dueOffsetDays: 10,
          description: 'Governing law, elements of each claim, available defences and limitation issues.' },
        { id: 'facts-3', title: 'Outline the deposition of the key witness', assigneeType: 'agent', workflowName: 'Deposition Outline', reviewGate: true, dueOffsetDays: 14,
          description: 'Topics and questions for the most important witness, tied to the documents.' },
      ] },
      { id: 'assess', title: 'Assessment', tasks: [
        { id: 'assess-1', title: 'Estimate exposure, costs and timeline', assigneeType: 'user', dueOffsetDays: 16,
          description: 'Range of outcomes, litigation budget and key milestones.' },
        { id: 'assess-2', title: 'Deliver the early case assessment', assigneeType: 'user', reviewGate: true, dueOffsetDays: 20,
          description: 'Written recommendation: settle, defend, or pursue an early dispositive motion.' },
        { id: 'assess-3', title: 'Client decision on strategy and settlement authority', assigneeType: 'client', dueOffsetDays: 25,
          description: 'Client confirms the strategy and any settlement authority.' },
      ] },
    ] },
  },
  {
    name: 'Regulatory inquiry response',
    practiceArea: 'Regulatory',
    description: 'Respond to a regulator\'s request or investigation: triage deadlines, collect and review documents, analyse the rules and submit the response.',
    definition: { phases: [
      { id: 'triage', title: 'Triage', tasks: [
        { id: 'triage-1', title: 'Map each request item, deadline and extension options', assigneeType: 'user', dueOffsetDays: 1,
          description: 'Tracker of every request with its deadline; decide whether to seek an extension or narrowing.' },
        { id: 'triage-2', title: 'Identify custodians and data sources', assigneeType: 'client', dueOffsetDays: 3,
          description: 'Client to confirm who holds responsive documents and where data lives.' },
        { id: 'triage-3', title: 'Issue a document preservation notice', assigneeType: 'user', reviewGate: true, dueOffsetDays: 3,
          description: 'Preservation notice to the custodians.' },
      ] },
      { id: 'analysis', title: 'Analysis and review', tasks: [
        { id: 'analysis-1', title: 'Memo on the regulatory framework at issue', assigneeType: 'agent', workflowName: 'Regulatory Change Memo', reviewGate: true, dueOffsetDays: 7,
          description: 'The rules the regulator is examining, recent changes and enforcement trends.' },
        { id: 'analysis-2', title: 'Review documents for responsiveness and privilege', assigneeType: 'user', dueOffsetDays: 14,
          description: 'First-level review with a privilege log.' },
      ] },
      { id: 'response', title: 'Response', tasks: [
        { id: 'response-1', title: 'Draft the written response', assigneeType: 'user', reviewGate: true, dueOffsetDays: 20,
          description: 'Narrative response to each request item with the production index.' },
        { id: 'response-2', title: 'Client approval of the submission', assigneeType: 'client', dueOffsetDays: 23,
          description: 'Client signs off on the final submission and certifications.' },
        { id: 'response-3', title: 'Prepare a client alert on the outcome', assigneeType: 'agent', workflowName: 'Client Alert', reviewGate: true, dueOffsetDays: 30,
          description: 'Short client-facing note on lessons learned and any compliance changes.' },
      ] },
    ] },
  },
];

/** Upserts the system templates by name (serialised with an advisory lock so concurrent API boots don't duplicate). */
export async function upsertSystemMatterTemplates(): Promise<number> {
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('edura:matter_templates:seed'))`);
    for (const t of SYSTEM_MATTER_TEMPLATES) {
      const [existing] = await tx.select({ id: matterTemplates.id, definition: matterTemplates.definition, description: matterTemplates.description, practiceArea: matterTemplates.practiceArea })
        .from(matterTemplates).where(and(isNull(matterTemplates.workspaceId), eq(matterTemplates.name, t.name))).limit(1);
      if (!existing) {
        await tx.insert(matterTemplates).values({ workspaceId: null, ownerId: null, name: t.name, description: t.description, practiceArea: t.practiceArea, definition: t.definition });
      } else if (JSON.stringify(existing.definition) !== JSON.stringify(t.definition) || existing.description !== t.description || existing.practiceArea !== t.practiceArea) {
        await tx.update(matterTemplates).set({ description: t.description, practiceArea: t.practiceArea, definition: t.definition }).where(eq(matterTemplates.id, existing.id));
      }
    }
  });
  return SYSTEM_MATTER_TEMPLATES.length;
}

/** Seeds the system templates when the API boots (also when e2e tests boot their own app). */
@Injectable()
export class MatterTemplatesSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger('Matters');
  async onApplicationBootstrap(): Promise<void> {
    try {
      const n = await upsertSystemMatterTemplates();
      this.logger.log(`system matter templates synced (${n})`);
    } catch (err) {
      this.logger.error(`could not sync system matter templates: ${(err as Error).message}`);
    }
  }
}
