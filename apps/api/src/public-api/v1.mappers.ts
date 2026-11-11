// Internal DTO / row → stable public v1 DTO. New internal fields never leak into the public API by accident.
import type { documents, domainEvents } from '@edura/db';
import type {
  AgentRunDTO, Citation, ContractDetailDTO, ContractFindingDTO, ContractSummaryDTO, FileDTO, FileTextDTO, GridDetailDTO,
  GridSummaryDTO, IntakeRequestDetailDTO, IntakeRequestSummaryDTO, MessageDTO, ProjectDTO, ResearchRunDTO, ResearchRunSummaryDTO,
  V1AgentRunDTO, V1CitationDTO, V1ContractDTO, V1ContractFindingDTO, V1ContractSummaryDTO, V1DocumentDTO, V1EventDTO, V1FileDTO,
  V1FileTextDTO, V1GridDTO, V1GridSummaryDTO, V1IntakeRequestDTO, V1MessageDTO, V1ProjectDTO, V1ResearchRunDTO,
} from '@edura/shared';

const isoOrNull = (d: Date | string | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

export function v1Citation(c: Citation): V1CitationDTO {
  const t = c.target;
  return {
    index: c.index, kind: t.kind,
    fileId: t.kind === 'file' ? t.fileId : null, fileName: t.kind === 'file' ? t.fileName : null, page: t.kind === 'file' ? t.page ?? null : null,
    sourceId: t.kind === 'source' ? t.sourceId : null, title: t.kind === 'source' ? t.title : null, url: t.kind === 'source' ? t.url : null,
    quote: c.quote, verification: c.verification,
  };
}
const cites = (list: Citation[] | null | undefined): V1CitationDTO[] => (list ?? []).map(v1Citation);

export const v1Project = (p: ProjectDTO): V1ProjectDTO => ({
  id: p.id, name: p.name, description: p.description, isKnowledgeBase: p.isKnowledgeBase, fileCount: p.fileCount, readyCount: p.readyCount,
  createdAt: p.createdAt, updatedAt: p.updatedAt,
});

export const v1File = (f: FileDTO): V1FileDTO => ({
  id: f.id, projectId: f.projectId, name: f.name, ext: f.ext, mimeType: f.mimeType, sizeBytes: f.sizeBytes, status: f.status, error: f.error,
  pageCount: f.pageCount, summary: f.summary, docType: f.docType, createdAt: f.createdAt,
});

export const v1FileText = (t: FileTextDTO): V1FileTextDTO => ({ fileId: t.fileId, name: t.name, text: t.text, pages: t.pages });

export const v1Message = (m: MessageDTO): V1MessageDTO => ({
  id: m.id, role: m.role, content: m.content, citations: cites(m.citations), outputKind: m.outputKind, draft: m.draft, model: m.model, createdAt: m.createdAt,
});

export const v1GridSummary = (g: GridSummaryDTO): V1GridSummaryDTO => ({
  id: g.id, projectId: g.projectId, name: g.name, rowCount: g.rowCount, columnCount: g.columnCount, updatedAt: g.updatedAt,
});
export const v1Grid = (g: GridDetailDTO): V1GridDTO => ({
  ...v1GridSummary(g),
  columns: g.columns.map((c) => ({ id: c.id, title: c.title, prompt: c.prompt, type: c.type, options: c.options })),
  rows: g.rows.map((r) => ({ id: r.id, fileId: r.fileId, fileName: r.fileName })),
  cells: g.cells.map((c) => ({
    rowId: c.rowId, columnId: c.columnId, status: c.status, value: c.value, verdict: c.verdict, rationale: c.rationale, citations: cites(c.citations), error: c.error,
  })),
  running: g.cells.some((c) => c.status === 'pending' || c.status === 'running'),
});

export const v1ContractSummary = (c: ContractSummaryDTO): V1ContractSummaryDTO => {
  const extra = c as ContractSummaryDTO & { createdAt?: string; updatedAt?: string };
  return {
    id: c.id, title: c.title, counterparty: c.counterparty, contractType: c.contractType, status: c.status, playbookId: c.playbookId,
    projectId: c.projectId, matterId: c.matterId, fileId: c.fileId, fileName: c.fileName, versionNumber: c.versionNumber, riskLevel: c.riskLevel,
    pendingFindings: c.pendingCount, createdAt: isoOrNull(extra.createdAt), updatedAt: isoOrNull(extra.updatedAt),
  };
};
export const v1Finding = (f: ContractFindingDTO): V1ContractFindingDTO => ({
  id: f.id, ruleTitle: f.ruleTitle, severity: f.severity, label: f.label, status: f.status, clauseText: f.clauseText, explanation: f.explanation,
  suggestedRedline: f.suggestedRedline, citations: cites(f.citations), error: f.error, updatedAt: f.updatedAt,
});
export const v1Contract = (c: ContractDetailDTO): V1ContractDTO => ({
  ...v1ContractSummary(c), summary: c.summary, error: c.error, findings: c.findings.map(v1Finding),
});

export function v1Intake(r: IntakeRequestSummaryDTO | IntakeRequestDetailDTO): V1IntakeRequestDTO {
  const x = r as IntakeRequestDetailDTO & { createdAt?: string; updatedAt?: string };
  return {
    id: x.id, reference: x.reference, title: x.title, typeId: x.typeId, typeName: x.typeName, status: x.status, priority: x.priority,
    channel: x.channel, requesterName: x.requesterName, requesterEmail: x.requesterEmail, assigneeName: x.assigneeName, dueAt: x.dueAt,
    resolution: 'resolution' in x ? x.resolution ?? null : null,
    ...('description' in x ? { description: x.description, answers: x.answers } : {}),
    createdAt: isoOrNull(x.createdAt), updatedAt: isoOrNull(x.updatedAt),
  };
}

export function v1Research(r: ResearchRunSummaryDTO | ResearchRunDTO): V1ResearchRunDTO {
  const base: V1ResearchRunDTO = {
    id: r.id, title: r.title, question: r.question, status: r.status, jurisdictions: r.jurisdictions, sources: r.sources, projectIds: r.projectIds,
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
  if (!('plan' in r)) return base;
  return {
    ...base,
    plan: r.plan.map((s) => ({ id: s.id, question: s.question, searches: s.searches.map((q) => ({ id: q.id, source: q.source, query: q.query, status: q.status })) })),
    report: r.report, citations: cites(r.citations), error: r.error, notes: r.notes,
  };
}

export const v1AgentRun = (r: AgentRunDTO): V1AgentRunDTO => ({
  id: r.id, task: r.task, status: r.status,
  plan: (r.plan ?? []).map((s) => ({ id: s.id, title: s.title, kind: s.kind, ...(s.detail !== undefined ? { detail: s.detail } : {}), ...(s.status ? { status: s.status } : {}) })),
  workflowId: r.workflowId, pendingQuestion: r.pendingQuestion, output: r.output, citations: cites(r.outputCitations), error: r.error,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

export const v1Document = (d: typeof documents.$inferSelect, withText: boolean): V1DocumentDTO => ({
  id: d.id, title: d.title, projectId: d.projectId, matterId: d.matterId, version: d.version,
  ...(withText ? { contentText: d.contentText } : {}),
  createdAt: d.createdAt.toISOString(), updatedAt: d.updatedAt.toISOString(),
});

/** The event envelope shared by GET /v1/events and webhook bodies. */
export const v1Event = (e: typeof domainEvents.$inferSelect): V1EventDTO => ({
  id: e.id, type: e.type, timestamp: e.createdAt.toISOString(), workspaceId: e.workspaceId,
  resource: { type: e.resourceType, id: e.resourceId }, data: e.data ?? {},
});
