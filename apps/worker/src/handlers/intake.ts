// Phase 3 — Intake worker: AI triage, routing (lawyer, agent run, contract review), and tick() for SLA escalation
// and agent follow-up. Owned by the Intake agent (see docs/04-phase3-contracts.md).
import type { Job } from 'bullmq';
import pino from 'pino';
import {
  agentRuns, and, auditEvents, eq, files, getDb, inArray, intakeMessages, intakeRequests,
  intakeRequestTypes, intakeRules, isNotNull, memberships, notInArray, notify, sql, workflows, workspaces, type NotificationRow,
} from '@edura/db';
import { channel, enqueueAgent, enqueueContract, publish, type IntakeJob } from '@edura/queue';
import { getFileText } from '@edura/retrieval';
import {
  autoApproveScheduledRun, createContractFromFile, evaluateIntakeRules, intakeAnswerGaps, prepareContractReview, triageIntakeRequest, type IntakeRuleInput,
} from '@edura/ai';
import type { IntakeFieldDTO, IntakePriorityLevel, IntakeRouteDTO, IntakeTriageDTO } from '@edura/shared';

const log = pino({ name: 'edura-intake', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const CLOSED = ['resolved', 'closed'] as const;
/**
 * Ask the requester for missing details at most once. After their reply the request is routed with what we
 * have, and the lawyer follows up on anything still missing.
 */
const MAX_ASK_ROUNDS = 1;
const ATTACHMENT_EXCERPT = 4000;
const MAX_ATTACHMENTS_READ = 5;
const DRAFT_MAX_CHARS = 20_000;
const TICK_BATCH = 500;

type RequestRow = typeof intakeRequests.$inferSelect;
type TypeRow = typeof intakeRequestTypes.$inferSelect;
type Meta = Record<string, unknown> & {
  route?: IntakeRouteDTO;
  escalateTo?: string[];
  escalatedAt?: string;
  askRounds?: number;
  draftResolution?: string;
  draftRunId?: string;
  failedRunId?: string;
  attentionKey?: string;
  autoApprovedRunId?: string;
  ruleName?: string | null;
};

const metaOf = (r: { metadata: unknown }): Meta => ((r.metadata ?? {}) as Meta);
const fieldsOf = (t: { fields: unknown }): IntakeFieldDTO[] => (Array.isArray(t.fields) ? t.fields : []) as IntakeFieldDTO[];

const publishFn = (uid: string, row: NotificationRow) => publish(channel.notifications(uid), { type: 'notification', notification: row });

async function safePublish(ch: string, event: Record<string, unknown>): Promise<void> {
  try { await publish(ch, event); } catch (e) { log.warn({ err: errMsg(e) }, 'publish failed'); }
}

async function notifyUsers(workspaceId: string, userIds: Array<string | null | undefined>, kind: string, title: string, body: string, link: string): Promise<void> {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  if (!ids.length) return;
  try {
    await notify({ workspaceId, userIds: ids, kind, title, body: body.slice(0, 500), link }, publishFn);
  } catch (e) {
    log.warn({ kind, err: errMsg(e) }, 'notify failed');
  }
}

async function auditSystem(workspaceId: string, requestId: string, action: 'intake.route' | 'intake.status', metadata: Record<string, unknown>): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({
      workspaceId, userId: null, action, resourceType: 'intake_request', resourceId: requestId, metadata,
    });
  } catch (e) {
    log.warn({ requestId, err: errMsg(e) }, 'audit failed');
  }
}

/** Requester-visible message from the intake assistant. */
async function postAgentMessage(requestId: string, body: string, internal = false): Promise<void> {
  await getDb().insert(intakeMessages).values({
    requestId, authorUserId: null, authorName: 'Intake assistant', fromRequester: false, fromAgent: true, internal, body: body.slice(0, 10_000),
  });
}

async function adminIds(workspaceId: string): Promise<string[]> {
  const rows = await getDb().select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.role, ['owner', 'admin'])));
  return rows.map((r) => r.userId);
}

/** A user who can own runs, contracts and uploads made on behalf of a request. */
async function ownerFor(row: RequestRow): Promise<string> {
  const ids = [row.assigneeId, row.reviewerId, row.requesterUserId];
  for (const id of ids) if (id) return id;
  const [admin] = await getDb().select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, row.workspaceId), inArray(memberships.role, ['owner', 'admin'])))
    .orderBy(memberships.createdAt).limit(1);
  if (!admin) throw new Error('workspace has no owner or admin');
  return admin.userId;
}

async function loadRequest(requestId: string): Promise<RequestRow | null> {
  const [row] = await getDb().select().from(intakeRequests).where(eq(intakeRequests.id, requestId)).limit(1);
  return row ?? null;
}

async function requestFiles(row: RequestRow) {
  return getDb().select({ id: files.id, name: files.name, ext: files.ext, status: files.status })
    .from(files)
    .where(and(eq(files.workspaceId, row.workspaceId), sql`${files.metadata}->>'intakeRequestId' = ${row.id}`))
    .orderBy(files.createdAt);
}

// ───────────────────────── triage ─────────────────────────

/** AI triage, then rules, then either a request for details or the routed action. */
export async function triageRequest(requestId: string): Promise<void> {
  const db = getDb();
  const row = await loadRequest(requestId);
  if (!row || (CLOSED as readonly string[]).includes(row.status)) return;
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, row.workspaceId)).limit(1);
  const types = await db.select().from(intakeRequestTypes).where(eq(intakeRequestTypes.workspaceId, row.workspaceId))
    .orderBy(intakeRequestTypes.sortOrder);
  const activeTypes = types.filter((t) => t.active);
  const atts = await requestFiles(row);
  const attachments: { name: string; text: string }[] = [];
  for (const f of atts.slice(0, MAX_ATTACHMENTS_READ)) {
    let text = '';
    if (f.status === 'ready') {
      try { text = (await getFileText(f.id))?.text.slice(0, ATTACHMENT_EXCERPT) ?? ''; } catch { text = ''; }
    }
    attachments.push({ name: f.name, text });
  }
  const answers = (row.answers ?? {}) as Record<string, unknown>;
  const ai = await triageIntakeRequest({
    workspaceId: row.workspaceId,
    userId: row.requesterUserId ?? null,
    allowedModelTiers: ws?.settings?.allowedModelTiers,
    request: { title: row.title, description: row.description, answers, typeId: row.typeId },
    types: activeTypes.map((t) => ({ id: t.id, name: t.name, description: t.description, fields: fieldsOf(t) })),
    attachments,
  });

  // Type: the requester's choice, else the AI suggestion. Type-scoped rules then see the effective type.
  const effectiveTypeId = row.typeId ?? ai.suggestedTypeId ?? null;
  const effectiveType = types.find((t) => t.id === effectiveTypeId) ?? null;
  const rules = await db.select().from(intakeRules).where(eq(intakeRules.workspaceId, row.workspaceId));
  const match = evaluateIntakeRules({
    typeId: effectiveTypeId, title: row.title, priority: row.priority, answers, requesterEmail: row.requesterEmail,
  }, rules as unknown as IntakeRuleInput[]);
  const action = match?.action ?? {};
  const typeRoute = (effectiveType?.route ?? { kind: 'lawyer' }) as Partial<IntakeRouteDTO> & { kind: IntakeRouteDTO['kind'] };
  const ruleRoute = action.route;
  const route: IntakeRouteDTO = {
    kind: ruleRoute?.kind ?? typeRoute.kind,
    workflowId: ruleRoute?.workflowId ?? typeRoute.workflowId ?? null,
    playbookId: ruleRoute?.playbookId ?? typeRoute.playbookId ?? null,
    autoRun: ruleRoute?.autoRun ?? typeRoute.autoRun ?? false,
  };

  const gaps = effectiveType ? intakeAnswerGaps(fieldsOf(effectiveType), answers, atts.length) : [];
  const questions = [...new Set([...gaps, ...ai.missingDetails])].slice(0, 4);
  const now = new Date();
  const m = metaOf(row);
  const askRounds = typeof m.askRounds === 'number' ? m.askRounds : 0;
  const triage: IntakeTriageDTO = {
    summary: ai.summary,
    suggestedTypeId: ai.suggestedTypeId,
    suggestedTypeName: ai.suggestedTypeId ? types.find((t) => t.id === ai.suggestedTypeId)?.name ?? null : null,
    priority: ai.priority,
    riskFlags: ai.riskFlags,
    missingDetails: questions,
    ruleName: match?.rule.name ?? null,
    triagedAt: now.toISOString(),
  };
  const priority: IntakePriorityLevel = action.priority ?? (row.priority === 'normal' ? ai.priority : row.priority);
  const assigneeId = action.assigneeId ?? effectiveType?.defaultAssigneeId ?? row.assigneeId ?? null;
  const reviewerId = action.reviewerId ?? effectiveType?.defaultReviewerId ?? row.reviewerId ?? null;
  const escalateTo = [...new Set([...(m.escalateTo ?? []), ...(action.escalateTo ?? [])])];

  await db.update(intakeRequests).set({
    typeId: effectiveTypeId, priority, assigneeId, reviewerId, triage: triage as unknown as Record<string, unknown>,
    metadata: { ...m, route, escalateTo, ruleName: match?.rule.name ?? null },
    updatedAt: now,
  }).where(eq(intakeRequests.id, row.id));

  if (questions.length && askRounds < MAX_ASK_ROUNDS) {
    await postAgentMessage(row.id, `Before we can route this request, could you tell us:\n${questions.map((q) => `- ${q}`).join('\n')}`);
    await db.update(intakeRequests).set({
      status: 'waiting_on_requester',
      metadata: { ...m, route, escalateTo, ruleName: match?.rule.name ?? null, askRounds: askRounds + 1 },
      updatedAt: new Date(),
    }).where(eq(intakeRequests.id, row.id));
    await notifyUsers(row.workspaceId, [row.requesterUserId], 'intake.needs_info', `${row.reference} needs more details`,
      questions[0] ?? '', `/intake/${row.id}`);
    await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status: 'waiting_on_requester' });
    log.info({ requestId, questions: questions.length }, 'intake asked the requester for details');
    return;
  }

  await applyRoute(requestId, false);
}

// ───────────────────────── routing ─────────────────────────

/**
 * Carry out the request's route. Without `force`, a route that already ran (an agent run already started, a
 * contract already created) is left alone, so a re-triage does not duplicate work.
 */
export async function applyRoute(requestId: string, force: boolean): Promise<void> {
  const db = getDb();
  const row = await loadRequest(requestId);
  if (!row || (CLOSED as readonly string[]).includes(row.status)) return;
  const m = metaOf(row);
  const [type] = row.typeId
    ? await db.select().from(intakeRequestTypes).where(eq(intakeRequestTypes.id, row.typeId)).limit(1)
    : [];
  const route: IntakeRouteDTO = m.route ?? {
    kind: (type?.route as IntakeRouteDTO | undefined)?.kind ?? 'lawyer',
    workflowId: (type?.route as IntakeRouteDTO | undefined)?.workflowId ?? null,
    playbookId: (type?.route as IntakeRouteDTO | undefined)?.playbookId ?? null,
    autoRun: (type?.route as IntakeRouteDTO | undefined)?.autoRun ?? false,
  };

  if (route.kind === 'agent') {
    if (row.agentRunId && !force) return;
    const wf = route.workflowId
      ? (await db.select({ id: workflows.id, workspaceId: workflows.workspaceId }).from(workflows).where(eq(workflows.id, route.workflowId)).limit(1))[0]
      : undefined;
    if (!wf || (wf.workspaceId !== null && wf.workspaceId !== row.workspaceId)) {
      await postAgentMessage(row.id, 'No agent workflow is set for this request type, so a lawyer will pick it up.', true);
      await assignOnly(row);
      return;
    }
    const answers = (row.answers ?? {}) as Record<string, unknown>;
    const inputs: Record<string, string> = { reference: row.reference, title: row.title, description: row.description };
    for (const [k, v] of Object.entries(answers)) inputs[k] = String(v ?? '');
    const attachments = await requestFiles(row);
    const userId = await ownerFor(row);
    const [run] = await db.insert(agentRuns).values({
      workspaceId: row.workspaceId, userId, task: `Intake ${row.reference}: ${row.title}`.slice(0, 500),
      context: { sources: [], projectIds: [], fileIds: attachments.map((a) => a.id) },
      workflowId: wf.id, inputs, status: 'planning',
    }).returning({ id: agentRuns.id });
    await enqueueAgent({ runId: run!.id, action: 'plan' });
    await db.update(intakeRequests).set({
      agentRunId: run!.id, workflowId: wf.id, status: 'in_progress', updatedAt: new Date(),
    }).where(eq(intakeRequests.id, row.id));
    await postAgentMessage(row.id, 'Your request is with the team\'s assistant. A lawyer reviews the result before you receive an answer.');
    await notifyUsers(row.workspaceId, [row.assigneeId, row.reviewerId], 'intake.routed', `${row.reference} is running an agent`, row.title, `/intake/${row.id}`);
    await auditSystem(row.workspaceId, row.id, 'intake.route', { kind: 'agent', runId: run!.id, workflowId: wf.id });
    await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status: 'in_progress' });
    return;
  }

  if (route.kind === 'contract_review') {
    if (row.contractId && !force) return;
    const docs = (await requestFiles(row)).filter((f) => ['docx', 'pdf'].includes((f.ext ?? '').toLowerCase()));
    const doc = docs[0];
    if (!doc) {
      await postAgentMessage(row.id, 'Please attach the contract as a Word (.docx) or PDF file so we can review it.');
      await db.update(intakeRequests).set({ status: 'waiting_on_requester', updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
      await notifyUsers(row.workspaceId, [row.requesterUserId], 'intake.needs_info', `${row.reference} needs the contract`, 'Attach a .docx or PDF file.', `/intake/${row.id}`);
      await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status: 'waiting_on_requester' });
      return;
    }
    const userId = await ownerFor(row);
    // Shared with POST /contracts and the Word add-in: contract + version 1 in one transaction.
    const c = await createContractFromFile({
      workspaceId: row.workspaceId, ownerId: userId, fileId: doc.id, matterId: row.matterId,
      playbookId: route.playbookId ?? null, title: `${row.reference}: ${row.title}`,
      metadata: { intakeRequestId: row.id }, versionNote: 'Submitted through intake', createdBy: userId,
    });
    await db.update(intakeRequests).set({
      contractId: c!.id, playbookId: route.playbookId ?? null, status: 'in_progress', updatedAt: new Date(),
    }).where(eq(intakeRequests.id, row.id));
    if (route.playbookId) {
      try {
        await prepareContractReview(c!.id, {});
        await enqueueContract({ contractId: c!.id, action: 'review' });
      } catch (e) {
        log.warn({ requestId, err: errMsg(e) }, 'contract review not started');
      }
    }
    await postAgentMessage(row.id, 'We have received your contract and started the review. A lawyer follows up with you.');
    await notifyUsers(row.workspaceId, [row.assigneeId, row.reviewerId], 'intake.routed', `${row.reference}: contract review started`, row.title, `/intake/${row.id}`);
    await auditSystem(row.workspaceId, row.id, 'intake.route', { kind: 'contract_review', contractId: c!.id });
    await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status: 'in_progress' });
    return;
  }

  await assignOnly(row);
}

/** Lawyer route: hand the request to its assignee (or leave it in the queue). */
async function assignOnly(row: RequestRow): Promise<void> {
  const status: RequestRow['status'] = row.assigneeId
    ? (row.status === 'new' || row.status === 'triage' || row.status === 'waiting_on_requester' ? 'in_progress' : row.status)
    : (row.status === 'new' ? 'triage' : row.status);
  await getDb().update(intakeRequests).set({ status, updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
  await notifyUsers(row.workspaceId, [row.assigneeId], 'intake.assigned', `Request ${row.reference} is assigned to you`, row.title, `/intake/${row.id}`);
  await auditSystem(row.workspaceId, row.id, 'intake.route', { kind: 'lawyer', assigneeId: row.assigneeId });
  await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status });
}

// ───────────────────────── tick: SLA escalation and agent follow-up ─────────────────────────

/** The deadline in effect: the explicit due date, else created plus the type's SLA. Pure. */
export function intakeDeadline(row: { dueAt: Date | null; createdAt: Date }, slaHours: number | null | undefined): Date | null {
  if (row.dueAt) return new Date(row.dueAt);
  if (slaHours && slaHours > 0) return new Date(new Date(row.createdAt).getTime() + slaHours * 3_600_000);
  return null;
}

async function escalateOverdue(now: Date): Promise<void> {
  const db = getDb();
  const open = await db.select().from(intakeRequests)
    .where(notInArray(intakeRequests.status, [...CLOSED]))
    .orderBy(intakeRequests.createdAt).limit(TICK_BATCH);
  const candidates = open.filter((r) => !metaOf(r).escalatedAt);
  if (!candidates.length) return;
  const typeIds = [...new Set(candidates.map((r) => r.typeId).filter((x): x is string => !!x))];
  const types = typeIds.length
    ? await db.select({ id: intakeRequestTypes.id, slaHours: intakeRequestTypes.slaHours }).from(intakeRequestTypes)
      .where(inArray(intakeRequestTypes.id, typeIds))
    : [];
  const slaById = new Map(types.map((t) => [t.id, t.slaHours]));
  for (const row of candidates) {
    const deadline = intakeDeadline(row, row.typeId ? slaById.get(row.typeId) : null);
    if (!deadline || deadline.getTime() > now.getTime()) continue;
    const m = metaOf(row);
    const admins = await adminIds(row.workspaceId);
    const escalateTo = Array.isArray(m.escalateTo) ? m.escalateTo : [];
    await db.update(intakeRequests).set({
      priority: 'urgent', metadata: { ...m, escalatedAt: now.toISOString() }, updatedAt: now,
    }).where(eq(intakeRequests.id, row.id));
    await notifyUsers(row.workspaceId, [row.reviewerId, row.assigneeId, ...escalateTo, ...admins], 'intake.escalated',
      `${row.reference} is past its target`, row.title, `/intake/${row.id}`);
    await auditSystem(row.workspaceId, row.id, 'intake.status', { escalated: true, deadline: deadline.toISOString() });
    await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status: row.status });
    log.info({ requestId: row.id }, 'intake request escalated');
  }
}

/** Keep requests in step with their agent run: auto-approve, notify when input or review is needed, hold the draft. */
async function followAgentRuns(): Promise<void> {
  const db = getDb();
  const rows = await db.select().from(intakeRequests)
    .where(and(eq(intakeRequests.status, 'in_progress'), isNotNull(intakeRequests.agentRunId))).limit(TICK_BATCH);
  for (const row of rows) {
    if (!row.agentRunId) continue;
    const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, row.agentRunId)).limit(1);
    if (!run) continue;
    const m = metaOf(row);
    const recipients = [row.reviewerId, row.assigneeId];
    const autoRun = m.route?.autoRun === true;
    try {
      if (run.status === 'awaiting_approval' && autoRun && m.autoApprovedRunId !== run.id) {
        await autoApproveScheduledRun(run.id);
        await db.update(intakeRequests).set({ metadata: { ...m, autoApprovedRunId: run.id } }).where(eq(intakeRequests.id, row.id));
        continue;
      }
      if (run.status === 'awaiting_input') {
        const key = `${run.id}:input:${run.pendingQuestion?.questionId ?? ''}`;
        if (m.attentionKey === key) continue;
        await notifyUsers(row.workspaceId, recipients, 'intake.needs_input', `${row.reference}: the agent needs input`,
          run.pendingQuestion?.question ?? 'Open the request to answer.', `/intake/${row.id}`);
        await db.update(intakeRequests).set({ metadata: { ...m, attentionKey: key } }).where(eq(intakeRequests.id, row.id));
        continue;
      }
      if (run.status === 'awaiting_approval' && !autoRun) {
        const key = `${run.id}:approve`;
        if (m.attentionKey === key) continue;
        await notifyUsers(row.workspaceId, recipients, 'intake.needs_approval', `${row.reference}: agent plan to approve`,
          row.title, `/intake/${row.id}`);
        await db.update(intakeRequests).set({ metadata: { ...m, attentionKey: key } }).where(eq(intakeRequests.id, row.id));
        continue;
      }
      if (run.status === 'completed' && m.draftRunId !== run.id) {
        const draft = (run.output ?? '').replace(/\[\[c:\d+\]\]/g, '').trim().slice(0, DRAFT_MAX_CHARS);
        await db.update(intakeRequests).set({
          status: 'in_review', metadata: { ...m, draftResolution: draft, draftRunId: run.id }, updatedAt: new Date(),
        }).where(eq(intakeRequests.id, row.id));
        await notifyUsers(row.workspaceId, recipients, 'intake.review', `Draft ready for review: ${row.reference}`, row.title, `/intake/${row.id}`);
        await safePublish(channel.intake(row.workspaceId), { type: 'intake.request', requestId: row.id, status: 'in_review' });
        continue;
      }
      if ((run.status === 'failed' || run.status === 'cancelled') && m.failedRunId !== run.id) {
        const detail = run.error ? `: ${run.error.slice(0, 300)}` : '';
        await postAgentMessage(row.id, `The agent run ended (${run.status})${detail}. Run the route again from the request page.`, true);
        await db.update(intakeRequests).set({ metadata: { ...m, failedRunId: run.id }, updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
        await notifyUsers(row.workspaceId, recipients, 'intake.run_failed', `${row.reference}: the agent run failed`, run.error?.slice(0, 200) ?? '', `/intake/${row.id}`);
      }
    } catch (e) {
      log.warn({ requestId: row.id, err: errMsg(e) }, 'intake follow-up failed');
    }
  }
}

// ───────────────────────── entry points ─────────────────────────

/** Queue consumer for the 'intake' queue (`triage` and `run`). */
export async function process(job: Job<IntakeJob>): Promise<void> {
  const { requestId, action } = job.data;
  if (action === 'run') await applyRoute(requestId, true);
  else await triageRequest(requestId);
  log.info({ requestId, action }, 'intake job done');
}

/** Called about once a minute by main.ts under a Redis lock. */
export async function tick(now: Date): Promise<void> {
  await escalateOverdue(now);
  await followAgentRuns();
}
