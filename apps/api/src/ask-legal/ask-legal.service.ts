// Phase 13 — L1: Ask Legal — configuration, the approved-knowledge scope, the guarded answer pipeline, Send to Legal.
//
// Safety model (each point is covered by test/ask-legal.e2e.test.ts):
//  - Answers come ONLY from approved knowledge: hybrid search is scoped in SQL to the approved project ids, every returned
//    chunk is re-checked against that set, playbook rules come only from approved published playbooks, and the guardrail
//    check rejects any citation that does not point at a source passed to the model.
//  - Matter projects (the legal team's matter files) can never be approved, and are re-excluded at answer time.
//  - Ethical walls of the person asking apply to every approved project and playbook.
//  - Routing rules run before any model call and force "Send to Legal"; the draft for the lawyer is never shown.
//  - Every question is audited (ask_legal.ask, ids and counts only); the workspace DLP policy applies to the question
//    and the answer; questions are rate-limited per user.
import { BadRequestException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import {
  and, askLegalConfigs, askLegalQuestions, eq, files, getDb, inArray, intakePortals, intakeRequests, intakeRequestTypes, isNull, matters,
  memberships, invitations, playbookRules, playbooks, projects, sql, type AskLegalEvidence,
} from '@edura/db';
import {
  AskLegalConfigSchema, REQUESTER_SEATS_MIN, REQUESTER_SEATS_PER_FULL_SEAT,
  type AskLegalCitationDTO, type AskLegalConfig, type AskLegalConfigDTO, type AskLegalContext, type AskLegalPortalDTO,
  type AskLegalQuestionDTO, type AskLegalRequestRefDTO, type AskLegalSourceProjectDTO, type AskLegalStatus, type AskLegalTemplate,
} from '@edura/shared';
import { ai, retrieval } from '../common/lazy.js';
import { wallBlocks } from '../common/screening.js';
import type { AuthContext } from '../common/types.js';
import type { AuditService } from '../common/audit.service.js';
import {
  announceNewRequest, ensurePortal, ensureSeedTypes, fieldsOf, insertRequest, postMessage, queueIntake, rateLimit, saveIntakeFiles,
} from '../intake/intake.service.js';

const logger = new Logger('AskLegal');

export type QuestionRow = typeof askLegalQuestions.$inferSelect;

const TEAM = new Set(['owner', 'admin', 'member']);
export const isLegalTeam = (auth: AuthContext): boolean => TEAM.has(auth.role);
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

// ───────────── configuration ─────────────

export function defaultConfig(): AskLegalConfig {
  return AskLegalConfigSchema.parse({ routingRules: ai().defaultAskLegalRules() });
}

export async function loadConfig(workspaceId: string): Promise<{ config: AskLegalConfig; updatedAt: Date | null }> {
  const [row] = await getDb().select().from(askLegalConfigs).where(eq(askLegalConfigs.workspaceId, workspaceId)).limit(1);
  if (!row) return { config: defaultConfig(), updatedAt: null };
  const parsed = AskLegalConfigSchema.safeParse(row.config ?? {});
  const config = parsed.success ? parsed.data : defaultConfig();
  return { config: { ...config, enabled: row.enabled }, updatedAt: row.updatedAt };
}

/** Projects that can never be approved: deleted, missing, or holding a matter's files. */
async function projectProblems(workspaceId: string, ids: string[]): Promise<Map<string, AskLegalSourceProjectDTO['problem']>> {
  const out = new Map<string, AskLegalSourceProjectDTO['problem']>();
  if (!ids.length) return out;
  const db = getDb();
  const rows = await db.select({ id: projects.id, deletedAt: projects.deletedAt }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, ids)));
  const linked = await db.select({ projectId: matters.projectId }).from(matters)
    .where(and(eq(matters.workspaceId, workspaceId), inArray(matters.projectId, ids)));
  const matterLinked = new Set(linked.map((l) => l.projectId));
  const found = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    const r = found.get(id);
    out.set(id, !r ? 'missing' : r.deletedAt ? 'deleted' : matterLinked.has(id) ? 'matter' : null);
  }
  return out;
}

export async function validateConfig(workspaceId: string, cfg: AskLegalConfig): Promise<AskLegalConfig> {
  const ids = [...new Set(cfg.sources.map((s) => s.projectId))];
  const problems = await projectProblems(workspaceId, ids);
  for (const id of ids) {
    const p = problems.get(id);
    if (p === 'matter') throw new BadRequestException('A matter\'s Vault project cannot be used as Ask Legal knowledge. Choose policy, FAQ or playbook projects.');
    if (p) throw new BadRequestException('One of the chosen projects was not found in this workspace');
  }
  const pbIds = [...new Set(cfg.playbookIds)];
  if (pbIds.length) {
    const rows = await getDb().select({ id: playbooks.id, published: playbooks.published }).from(playbooks)
      .where(and(eq(playbooks.workspaceId, workspaceId), inArray(playbooks.id, pbIds)));
    if (rows.length !== pbIds.length) throw new BadRequestException('One of the chosen playbooks was not found in this workspace');
    if (rows.some((r) => !r.published)) throw new BadRequestException('Only published playbooks can be approved for Ask Legal');
  }
  if (cfg.nda.playbookId) {
    const [pb] = await getDb().select({ id: playbooks.id }).from(playbooks)
      .where(and(eq(playbooks.workspaceId, workspaceId), eq(playbooks.id, cfg.nda.playbookId))).limit(1);
    if (!pb) throw new BadRequestException('The NDA playbook was not found in this workspace');
  }
  if (cfg.faqProjectId && !cfg.sources.some((s) => s.projectId === cfg.faqProjectId && s.kind === 'faq')) {
    throw new BadRequestException('The FAQ project for promoted answers must be one of the approved FAQ sources');
  }
  if (cfg.nda.standardTermYears > cfg.nda.maxTermYears) throw new BadRequestException('The standard NDA term cannot be longer than the maximum term');
  // Dedupe sources (last kind wins) and give rules stable ids.
  const sources = [...new Map(cfg.sources.map((s) => [s.projectId, s])).values()];
  const routingRules = cfg.routingRules.map((r, i) => ({ ...r, id: r.id || `rule-${i + 1}-${Math.random().toString(36).slice(2, 7)}` }));
  return { ...cfg, sources, playbookIds: pbIds, routingRules };
}

export async function saveConfig(auth: AuthContext, cfg: AskLegalConfig): Promise<void> {
  const now = new Date();
  await getDb().insert(askLegalConfigs).values({
    workspaceId: auth.workspace.id, enabled: cfg.enabled, config: cfg, updatedBy: auth.user.id, updatedAt: now,
  }).onConflictDoUpdate({
    target: askLegalConfigs.workspaceId,
    set: { enabled: cfg.enabled, config: cfg, updatedBy: auth.user.id, updatedAt: now },
  });
}

export async function configDTO(workspaceId: string, cfg: AskLegalConfig, updatedAt: Date | null): Promise<AskLegalConfigDTO> {
  const db = getDb();
  const ids = cfg.sources.map((s) => s.projectId);
  const problems = await projectProblems(workspaceId, ids);
  const names = ids.length
    ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, ids)))
    : [];
  const counts = ids.length
    ? await db.select({
      projectId: files.projectId, n: sql<number>`count(*)::int`, ready: sql<number>`count(*) filter (where ${files.status} = 'ready')::int`,
    }).from(files).where(and(inArray(files.projectId, ids), isNull(files.deletedAt))).groupBy(files.projectId)
    : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const countOf = new Map(counts.map((c) => [c.projectId, c]));
  const pbs = cfg.playbookIds.length
    ? await db.select({ id: playbooks.id, name: playbooks.name, published: playbooks.published }).from(playbooks)
      .where(and(eq(playbooks.workspaceId, workspaceId), inArray(playbooks.id, cfg.playbookIds)))
    : [];
  return {
    ...cfg,
    updatedAt: iso(updatedAt),
    sourceProjects: cfg.sources.map((s) => ({
      projectId: s.projectId, kind: s.kind, name: nameOf.get(s.projectId) ?? '', problem: problems.has(s.projectId) ? problems.get(s.projectId)! : 'missing',
      fileCount: countOf.get(s.projectId)?.n ?? 0, readyCount: countOf.get(s.projectId)?.ready ?? 0,
    })),
    playbooks: pbs,
    askPath: '/ask',
  };
}

// ───────────── who may ask ─────────────

export function accessFor(auth: AuthContext, cfg: AskLegalConfig): { ok: boolean; reason: string | null } {
  if (auth.role === 'guest') return { ok: false, reason: 'guest' };
  if (!cfg.enabled) return { ok: false, reason: 'disabled' };
  if (auth.role === 'requester' ? !cfg.audience.requesters : !cfg.audience.internalUsers) return { ok: false, reason: 'audience' };
  if (cfg.audience.emailDomains.length) {
    const domain = auth.user.email.toLowerCase().split('@').pop() ?? '';
    if (!cfg.audience.emailDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) return { ok: false, reason: 'domain' };
  }
  return { ok: true, reason: null };
}

export async function requireAccess(auth: AuthContext): Promise<AskLegalConfig> {
  const { config } = await loadConfig(auth.workspace.id);
  const a = accessFor(auth, config);
  if (!a.ok) {
    if (a.reason === 'disabled') throw new NotFoundException('Ask Legal is not available in this workspace');
    throw new HttpException({ statusCode: 403, message: 'Ask Legal is not available to you. Contact your legal team.' }, 403);
  }
  return config;
}

export async function portalDTO(auth: AuthContext): Promise<AskLegalPortalDTO> {
  const { config } = await loadConfig(auth.workspace.id);
  const a = accessFor(auth, config);
  const [portal] = await getDb().select().from(intakePortals).where(eq(intakePortals.workspaceId, auth.workspace.id)).limit(1);
  return {
    enabled: config.enabled,
    canUse: a.ok,
    blockedReason: a.reason,
    title: config.title,
    intro: config.intro,
    disclaimer: config.disclaimer,
    workspaceName: auth.workspace.name,
    templates: { policy: true, nda: config.nda.enabled, contractReview: config.contractReview },
    nda: config.nda.enabled
      ? { allowedGoverningLaws: config.nda.allowedGoverningLaws, standardTermYears: config.nda.standardTermYears, maxTermYears: config.nda.maxTermYears, allowOneWay: config.nda.allowOneWay }
      : null,
    portalPath: portal?.enabled ? `/portal/${portal.slug}` : null,
    isRequester: auth.role === 'requester',
    isTeam: isLegalTeam(auth),
  };
}

/** Per-user rate limit across questions and templates (Redis; 429 when exceeded). */
export async function limitUser(auth: AuthContext, cfg: AskLegalConfig): Promise<void> {
  await rateLimit('asklegal', `${auth.workspace.id}:${auth.user.id}`, cfg.ratePerHour, 3600);
}

// ───────────── approved knowledge ─────────────

export interface Scope { projectIds: string[]; playbookIds: string[]; kindOf: Map<string, string> }

/** The approved projects and playbooks this person may draw answers from (matter projects and walled ones removed). */
export async function approvedScope(auth: AuthContext, cfg: AskLegalConfig): Promise<Scope> {
  const ids = [...new Set(cfg.sources.map((s) => s.projectId))];
  const problems = await projectProblems(auth.workspace.id, ids);
  const projectIds: string[] = [];
  for (const id of ids) {
    if (problems.get(id)) continue;
    if (await wallBlocks(auth, 'project', id)) continue;
    projectIds.push(id);
  }
  const playbookIds: string[] = [];
  if (cfg.playbookIds.length) {
    const rows = await getDb().select({ id: playbooks.id }).from(playbooks)
      .where(and(eq(playbooks.workspaceId, auth.workspace.id), inArray(playbooks.id, cfg.playbookIds), eq(playbooks.published, true)));
    for (const r of rows) if (!(await wallBlocks(auth, 'playbook', r.id))) playbookIds.push(r.id);
  }
  return { projectIds, playbookIds, kindOf: new Map(cfg.sources.map((s) => [s.projectId, s.kind])) };
}

type Knowledge = import('@edura/ai').AskLegalKnowledge;

/** Candidate passages: hybrid search scoped to the approved projects (re-checked) plus approved playbook rules. */
export async function gatherKnowledge(auth: AuthContext, scope: Scope, question: string): Promise<Knowledge[]> {
  const out: Knowledge[] = [];
  const allowed = new Set(scope.projectIds);
  if (scope.projectIds.length) {
    const chunks = await retrieval().hybridSearch({
      workspaceId: auth.workspace.id, query: question, projectIds: scope.projectIds, k: 16, locale: auth.user.locale ?? null,
    });
    for (const c of chunks) {
      // Defence in depth: never pass on a chunk from outside the approved set.
      if (!c.projectId || !allowed.has(c.projectId)) continue;
      out.push({ ref: c.chunkId, kind: 'document', title: c.fileName, text: c.text, fileId: c.fileId, projectId: c.projectId, page: c.page ?? null });
    }
  }
  if (scope.playbookIds.length) {
    const rules = await getDb().select({
      id: playbookRules.id, playbookId: playbookRules.playbookId, title: playbookRules.title, standard: playbookRules.standardPosition,
      guidance: playbookRules.guidance, name: playbooks.name,
    }).from(playbookRules).innerJoin(playbooks, eq(playbooks.id, playbookRules.playbookId))
      .where(and(inArray(playbookRules.playbookId, scope.playbookIds), eq(playbooks.workspaceId, auth.workspace.id))).limit(400);
    for (const r of rules) {
      out.push({
        ref: `playbook-rule:${r.id}`, kind: 'playbook', title: `${r.name}: ${r.title}`,
        text: `${r.title}. ${r.standard}${r.guidance ? ` ${r.guidance}` : ''}`, playbookId: r.playbookId,
      });
    }
  }
  return out;
}

// ───────────── DLP ─────────────

export interface DlpOutcome { blocked: boolean; text: string; counts: Record<string, number> }

/** Applies the workspace DLP policy (prompt scope) to text a business user typed. */
export async function dlpQuestion(auth: AuthContext, audit: AuditService, text: string): Promise<DlpOutcome> {
  const a = ai();
  const policy = await a.loadDlpPolicy(auth.workspace.id);
  if (!policy || policy.mode === 'off' || (!policy.detectors.length && !policy.customPatterns.length) || !policy.scope.prompts) return { blocked: false, text, counts: {} };
  const matches = a.dlpScanText(text, policy);
  if (!matches.length) return { blocked: false, text, counts: {} };
  const counts: Record<string, number> = {};
  for (const m of matches) counts[m.detector] = (counts[m.detector] ?? 0) + 1;
  const redacted = a.dlpRedactText(text, policy).text;
  const outcome = policy.mode === 'block' ? 'blocked' : policy.mode === 'warn' ? 'warned' : 'redacted';
  await audit.log(auth, 'security.dlp_hit', null, { mode: policy.mode, outcome, feature: 'ask_legal', scope: 'prompt', counts });
  return { blocked: policy.mode === 'block', text: policy.mode === 'warn' ? text : redacted, counts };
}

async function dlpAnswer(workspaceId: string, text: string): Promise<string> {
  const a = ai();
  const policy = await a.loadDlpPolicy(workspaceId);
  if (!policy || policy.mode === 'off' || policy.mode === 'warn' || (!policy.detectors.length && !policy.customPatterns.length)) return text;
  return a.dlpRedactText(text, policy).text;
}

// ───────────── the answer pipeline ─────────────

export interface AskResult {
  status: AskLegalStatus; answer: string | null; draft: string | null; citations: AskLegalCitationDTO[]; coverage: number | null;
  confidence: QuestionRow['confidence']; reason: string | null; matchedRule: QuestionRow['matchedRule']; evidence: AskLegalEvidence;
}

function citationsFor(text: string, sources: import('@edura/ai').AskLegalNumberedSource[], question: string): AskLegalCitationDTO[] {
  const cited = new Set([...text.matchAll(/\[\[c:(\d+)\]\]/g)].map((m) => Number(m[1])));
  return sources.filter((s) => cited.has(s.n)).map((s) => ({
    n: s.n, kind: s.kind, title: s.title, fileId: s.fileId ?? null, projectId: s.projectId ?? null, playbookId: s.playbookId ?? null,
    page: s.page ?? null, quote: ai().askLegalBestSentence(question, s.text).slice(0, 300),
  }));
}

/**
 * Routing rules first (no answer shown when one matches; a draft is kept for the lawyer), then approved knowledge only,
 * then the guardrail check. Never throws on a model failure: the question is "not covered" and can go to Legal.
 */
export async function runAnswer(auth: AuthContext, cfg: AskLegalConfig, question: string, context: AskLegalContext): Promise<AskResult> {
  const a = ai();
  const scope = await approvedScope(auth, cfg);
  const evidence: AskLegalEvidence = { approvedProjectIds: scope.projectIds, approvedPlaybookIds: scope.playbookIds, fileIds: [], playbookIds: [], chunkIds: [] };
  const match = a.matchAskLegalRule(cfg.routingRules, question, context);
  const matchedRule = match ? { id: match.rule.id, name: match.rule.name, kind: match.rule.kind, message: match.rule.message } : null;

  let text = '';
  let sources: import('@edura/ai').AskLegalNumberedSource[] = [];
  try {
    const candidates = await gatherKnowledge(auth, scope, question);
    sources = a.relevantKnowledge(question, candidates);
    text = await a.draftAskLegalAnswer({
      workspaceId: auth.workspace.id, userId: auth.user.id, question, sources, tone: cfg.tone, locale: auth.user.locale ?? null,
      allowedModelTiers: auth.workspace.settings?.allowedModelTiers,
    });
  } catch (err) {
    if (err instanceof a.PolicyBlockedError) throw err;
    logger.warn(`answer failed: ${(err as Error).message}`);
    text = a.ASK_LEGAL_NOT_COVERED;
  }
  const check = a.checkAskLegalAnswer(text, sources, cfg.minCoverage);
  const safe = check.ok ? await dlpAnswer(auth.workspace.id, text) : null;
  const citations = check.ok ? citationsFor(text, sources, question) : [];
  for (const c of citations) {
    if (c.fileId) evidence.fileIds.push(c.fileId);
    if (c.playbookId) evidence.playbookIds.push(c.playbookId);
  }
  evidence.chunkIds = sources.filter((s) => check.cited.includes(s.n) && s.kind === 'document').map((s) => s.ref);
  if (match) {
    return { status: 'routed', answer: null, draft: safe, citations: [], coverage: check.ok ? check.coverage : null, confidence: null, reason: 'rule', matchedRule, evidence: { ...evidence, fileIds: [], playbookIds: [], chunkIds: [] } };
  }
  if (!check.ok) {
    return { status: 'not_covered', answer: null, draft: null, citations: [], coverage: check.reason === 'low_coverage' ? check.coverage : null, confidence: null, reason: check.reason === 'low_coverage' ? 'low_coverage' : 'not_covered', matchedRule: null, evidence };
  }
  return { status: 'answered', answer: safe, draft: null, citations, coverage: check.coverage, confidence: check.confidence, reason: null, matchedRule: null, evidence };
}

// ───────────── DTOs ─────────────

export async function requestRefs(workspaceId: string, ids: Array<string | null>): Promise<Map<string, AskLegalRequestRefDTO>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, AskLegalRequestRefDTO>();
  if (!wanted.length) return out;
  const rows = await getDb().select({
    id: intakeRequests.id, reference: intakeRequests.reference, status: intakeRequests.status, resolution: intakeRequests.resolution, updatedAt: intakeRequests.updatedAt,
  }).from(intakeRequests).where(and(eq(intakeRequests.workspaceId, workspaceId), inArray(intakeRequests.id, wanted)));
  for (const r of rows) out.set(r.id, { id: r.id, reference: r.reference, status: r.status, resolution: r.resolution, updatedAt: iso(r.updatedAt)! });
  return out;
}

export function questionDTO(row: QuestionRow, cfg: AskLegalConfig, request: AskLegalRequestRefDTO | null): AskLegalQuestionDTO {
  const m = (row.metadata ?? {}) as Record<string, unknown>;
  const rule = row.matchedRule;
  return {
    id: row.id,
    template: row.template,
    status: row.status,
    question: row.question,
    context: row.context ?? {},
    answer: row.status === 'answered' ? row.answer : null,
    citations: row.status === 'answered' ? (row.citations ?? []) : [],
    coverage: row.status === 'answered' ? row.coverage : null,
    confidence: row.status === 'answered' ? row.confidence : null,
    topic: row.topic,
    reason: row.reason,
    matchedRule: rule ? { name: rule.name, kind: rule.kind as 'keyword', message: rule.message } : null,
    canSendToLegal: !row.intakeRequestId && row.status !== 'blocked' && row.template === 'policy',
    request,
    feedback: row.helpful === null || row.helpful === undefined ? null : { helpful: row.helpful, comment: row.feedbackComment ?? '' },
    documentPath: row.template === 'nda' && typeof m.markdown === 'string' && row.status === 'answered' ? `/ask-legal/questions/${row.id}/document` : null,
    issues: Array.isArray(m.issues) ? (m.issues as string[]) : [],
    disclaimer: cfg.disclaimer,
    createdAt: iso(row.createdAt)!,
  };
}

export async function ownQuestion(auth: AuthContext, id: string): Promise<QuestionRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Question not found');
  const [row] = await getDb().select().from(askLegalQuestions)
    .where(and(eq(askLegalQuestions.id, id), eq(askLegalQuestions.workspaceId, auth.workspace.id), eq(askLegalQuestions.userId, auth.user.id))).limit(1);
  if (!row) throw new NotFoundException('Question not found');
  return row;
}

// ───────────── Send to Legal (intake) ─────────────

const TYPE_FOR: Record<AskLegalTemplate, string> = { policy: 'Policy question', nda: 'NDA review', contract_review: 'Vendor agreement or DPA' };
const CONTEXT_LABEL: Record<string, string> = { department: 'Department', country: 'Country', counterparty: 'Counterparty', contractValue: 'Contract value', neededBy: 'Needed by' };

export function contextLines(ctx: AskLegalContext): string[] {
  return Object.entries(ctx).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `- ${CONTEXT_LABEL[k] ?? k}: ${String(v)}`);
}

const neededByOf = (ctx: AskLegalContext | null | undefined): string | null =>
  typeof ctx?.neededBy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ctx.neededBy) && !Number.isNaN(Date.parse(ctx.neededBy)) ? ctx.neededBy : null;

/** Creates the intake request for a question (pre-filled), with the draft answer as an internal note for the lawyer. */
export async function createIntakeFor(auth: AuthContext, audit: AuditService, a: {
  template: AskLegalTemplate; title: string; description: string; answers: Record<string, unknown>; question: QuestionRow;
  draft: string | null; internalNote: string; attachments?: Array<{ name: string; mimeType: string; buffer: Buffer }>;
  uploaded?: Express.Multer.File[];
}): Promise<typeof intakeRequests.$inferSelect> {
  const db = getDb();
  await ensureSeedTypes(auth.workspace.id);
  const [type] = await db.select().from(intakeRequestTypes)
    .where(and(eq(intakeRequestTypes.workspaceId, auth.workspace.id), eq(intakeRequestTypes.name, TYPE_FOR[a.template]), eq(intakeRequestTypes.active, true))).limit(1);
  let answers: Record<string, unknown> = {};
  if (type) {
    const keys = new Set(fieldsOf(type).filter((f) => f.type !== 'file').map((f) => f.key));
    const raw = Object.fromEntries(Object.entries(a.answers).filter(([k]) => keys.has(k)));
    answers = ai().normalizeIntakeAnswers(fieldsOf(type), raw).answers;
  }
  const row = await insertRequest({
    workspaceId: auth.workspace.id, typeId: type?.id ?? null, title: a.title.slice(0, 200), description: a.description.slice(0, 10_000),
    answers, status: 'new', priority: 'normal', channel: 'web',
    requesterUserId: auth.user.id, requesterName: auth.user.name, requesterEmail: auth.user.email,
    metadata: {
      source: 'ask_legal',
      askLegal: { questionId: a.question.id, template: a.template, status: a.question.status, reason: a.question.reason, topic: a.question.topic, matchedRule: a.question.matchedRule?.name ?? null },
      ...(a.draft ? { draftResolution: a.draft } : {}),
      // The business user's "Needed by" date feeds the request's SLA deadline.
      ...(neededByOf(a.question.context) ? { neededBy: neededByOf(a.question.context) } : {}),
    },
  });
  if (a.internalNote) {
    await postMessage({ requestId: row.id, authorUserId: null, authorName: 'Ask Legal', fromRequester: false, fromAgent: true, internal: true, body: a.internalNote });
  }
  const fake = (a.attachments ?? []).map((f) => ({ originalname: f.name, mimetype: f.mimeType, buffer: f.buffer, size: f.buffer.length }) as Express.Multer.File);
  const all = [...(a.uploaded ?? []), ...fake];
  if (all.length) await saveIntakeFiles({ workspaceId: auth.workspace.id, uploaderId: auth.user.id, requestId: row.id, uploaded: all });
  try { await queueIntake(row.id, 'triage'); } catch (e) { logger.warn(`triage enqueue failed for ${row.id}: ${(e as Error).message}`); }
  await audit.log(auth, 'intake.submit', { type: 'intake_request', id: row.id }, { reference: row.reference, typeId: type?.id ?? null, source: 'ask_legal', files: all.length });
  await announceNewRequest(row);
  await db.update(askLegalQuestions).set({ intakeRequestId: row.id, updatedAt: new Date() }).where(eq(askLegalQuestions.id, a.question.id));
  return row;
}

/** The internal note for the lawyer: the routing reason, the draft answer and its approved sources. */
export function lawyerNote(row: QuestionRow, draft: string | null, citations: AskLegalCitationDTO[]): string {
  const lines = ['Sent from Ask Legal.'];
  if (row.status === 'routed' && row.matchedRule) lines.push(`Routing rule: ${row.matchedRule.name}.`);
  else if (row.status === 'not_covered') lines.push('The approved knowledge did not cover this question. Consider promoting your answer to the FAQ.');
  else if (row.status === 'answered') lines.push('Ask Legal answered from approved knowledge; the requester still wants a lawyer to look.');
  if (draft) {
    lines.push('', 'Draft answer from approved knowledge (not shown to the requester):', '', ai().stripMarkers(draft));
    if (citations.length) lines.push('', 'Sources:', ...citations.map((c) => `[${c.n}] ${c.title}`));
  }
  return lines.join('\n');
}

// ───────────── requester seats (billing plan rule) ─────────────

/** Requester seats are free: up to REQUESTER_SEATS_PER_FULL_SEAT per full seat the plan allows (min REQUESTER_SEATS_MIN). */
export async function requesterSeats(workspaceId: string): Promise<{ used: number; cap: number | null }> {
  const db = getDb();
  const [m] = await db.select({ n: sql<number>`count(*)::int` }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, 'requester')));
  const [i] = await db.select({ n: sql<number>`count(*)::int` }).from(invitations)
    .where(and(eq(invitations.workspaceId, workspaceId), eq(invitations.role, 'requester'), isNull(invitations.acceptedAt)));
  let cap: number | null = null;
  try {
    const a = ai();
    const ctx = await a.loadBillingContext(workspaceId);
    const full = a.seatCap(ctx, 'full');
    cap = full == null ? null : Math.max(REQUESTER_SEATS_MIN, full * REQUESTER_SEATS_PER_FULL_SEAT);
  } catch (e) {
    logger.warn(`billing context unavailable: ${(e as Error).message}`);
  }
  return { used: (m?.n ?? 0) + (i?.n ?? 0), cap };
}

export async function assertRequesterSeat(workspaceId: string, adding = 1): Promise<void> {
  const { used, cap } = await requesterSeats(workspaceId);
  if (cap != null && used + adding > cap) {
    throw new HttpException({
      statusCode: 402, message: `All ${cap} free Ask Legal requester seats are in use. Add full seats to raise the limit (${REQUESTER_SEATS_PER_FULL_SEAT} requesters per full seat).`,
      details: { code: 'plan_limit', limit: 'seats_requester', used, max: cap },
    }, 402);
  }
}

export { ensurePortal };
