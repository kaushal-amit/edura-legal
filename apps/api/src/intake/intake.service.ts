// Phase 3 — Intake: shared helpers for the internal, admin and public controllers (access, DTOs, uploads, limits).
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, auditEvents, eq, files, getDb, inArray, intakeMessages, intakePortals, intakeRequests, intakeRequestTypes, intakeRules,
  memberships, notify, playbooks, sql, users, workflows, workspaces, type NotificationRow,
} from '@edura/db';
import { channel, emitDomainEvent, enqueueIngest, enqueueIntake, publish, redisConnection } from '@edura/queue';
import {
  SUPPORTED_EXTENSIONS, INTAKE_PUBLIC_MAX_FILE_BYTES,
  type IntakeAttachmentDTO, type IntakeChannelName, type IntakeFieldDTO, type IntakeMessageDTO, type IntakePortalDTO,
  type IntakePriorityLevel, type IntakeRequestDetailDTO, type IntakeRequestStatus, type IntakeRequestSummaryDTO,
  type IntakeRouteDTO, type IntakeRuleDTO, type IntakeTriageDTO, type IntakeTypeDTO, type IntakeMemberDTO, type PublicIntakeRequestDTO,
  type IntakeAgentDraftDTO, intakeDeadline, intakeNeededByDate,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { uploadName } from '../common/uploads.js';
import { isAdminRole, type AuthContext } from '../common/types.js';

export type RequestRow = typeof intakeRequests.$inferSelect;
export type TypeRow = typeof intakeRequestTypes.$inferSelect;
export type RuleRow = typeof intakeRules.$inferSelect;
export type PortalRow = typeof intakePortals.$inferSelect;

const logger = new Logger('Intake');

export const OPEN_STATUSES: IntakeRequestStatus[] = ['new', 'triage', 'waiting_on_requester', 'in_progress', 'in_review'];
export const CLOSED_STATUSES: IntakeRequestStatus[] = ['resolved', 'closed'];
export const SUBMIT_LIMIT_PER_HOUR = Number(process.env.INTAKE_SUBMIT_LIMIT ?? 10);
export const READ_LIMIT_PER_MINUTE = Number(process.env.INTAKE_READ_LIMIT ?? 60);
export const REPLY_LIMIT_PER_HOUR = Number(process.env.INTAKE_REPLY_LIMIT ?? 30);
export const INTAKE_MAX_FILES = 10;
export const PUBLIC_TOKEN_RE = /^[A-Za-z0-9_-]{32,80}$/;

const TEAM_ROLES = new Set(['owner', 'admin', 'member']);
export const isTeam = (auth: AuthContext): boolean => TEAM_ROLES.has(auth.role);
export const isAdmin = (auth: AuthContext): boolean => isAdminRole(auth.role);
export const iso = (d: Date | null | undefined): string | null => (d ? new Date(d).toISOString() : null);
export const meta = (row: { metadata: unknown }): Record<string, unknown> => (row.metadata ?? {}) as Record<string, unknown>;

export function parseOrThrow<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    const msg = r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
    throw new BadRequestException(msg || 'Validation failed');
  }
  return r.data;
}

/** Multipart JSON field (answers) → object. Anything else is a validation error. */
export function parseJsonField(v: unknown, what: string): unknown {
  if (v === undefined || v === null || v === '') return {};
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { throw new BadRequestException(`${what} must be valid JSON`); }
}

export function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string })?.code === '23505';
}

/** Escape LIKE wildcards in user input. */
export function likeOf(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

// ───────────── rate limits (per IP, Redis INCR + EXPIRE, as in addin-auth) ─────────────

export async function rateLimit(scope: string, ip: string | null, limit: number, windowSeconds: number): Promise<void> {
  const key = `edura:intake:${scope}:${ip ?? 'unknown'}`;
  const redis = redisConnection();
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, windowSeconds);
  if (n > limit) throw new HttpException({ statusCode: 429, message: 'Too many requests. Try again later.' }, 429);
}

// ───────────── access ─────────────

/** Team (owner, admin, member) sees the shared queue. Viewers see only requests they submitted. Guests never reach intake. */
export function canViewRequest(auth: AuthContext, row: Pick<RequestRow, 'requesterUserId'>): boolean {
  return isTeam(auth) || row.requesterUserId === auth.user.id;
}

export async function requireRequest(auth: AuthContext, id: string): Promise<RequestRow> {
  assertUuid(id, 'Request');
  const [row] = await getDb().select().from(intakeRequests)
    .where(and(eq(intakeRequests.id, id), eq(intakeRequests.workspaceId, auth.workspace.id))).limit(1);
  if (!row || !canViewRequest(auth, row)) throw new NotFoundException('Request not found');
  return row;
}

export function requireTeam(auth: AuthContext): void {
  if (!isTeam(auth)) throw new HttpException({ statusCode: 403, message: 'Only the legal team can do this' }, 403);
}

/** Team members (owner, admin, member) of the workspace, by id and name only. */
export async function teamMembers(workspaceId: string): Promise<IntakeMemberDTO[]> {
  const rows = await getDb().select({ id: users.id, name: users.name, active: users.active, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.role, ['owner', 'admin', 'member'])));
  return rows.filter((r) => r.active).map((r) => ({ id: r.id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Every id must be a team member of the workspace. */
export async function assertTeamUsers(workspaceId: string, ids: Array<string | null | undefined>, what = 'User'): Promise<void> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return;
  const members = new Set((await teamMembers(workspaceId)).map((m) => m.id));
  for (const id of wanted) {
    assertUuid(id, what);
    if (!members.has(id)) throw new BadRequestException(`${what} is not a member of the legal team`);
  }
}

/** A workspace owner or admin: the fallback owner for runs, contracts and uploads that have no internal user. */
export async function adminUserId(workspaceId: string): Promise<string> {
  const [row] = await getDb().select({ userId: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.role, ['owner', 'admin'])))
    .orderBy(memberships.createdAt).limit(1);
  if (!row) throw new ConflictException('This workspace has no owner or admin');
  return row.userId;
}

/** Checks that a route's workflow and playbook belong to this workspace (or are built-in). */
export async function assertRouteRefs(workspaceId: string, route: { workflowId?: string | null; playbookId?: string | null } | undefined | null): Promise<void> {
  if (!route) return;
  if (route.workflowId) {
    const [wf] = await getDb().select({ id: workflows.id, workspaceId: workflows.workspaceId }).from(workflows)
      .where(eq(workflows.id, assertUuid(route.workflowId, 'Workflow'))).limit(1);
    if (!wf || (wf.workspaceId !== null && wf.workspaceId !== workspaceId)) throw new BadRequestException('Workflow not found in this workspace');
  }
  if (route.playbookId) {
    const [pb] = await getDb().select({ id: playbooks.id }).from(playbooks)
      .where(and(eq(playbooks.id, assertUuid(route.playbookId, 'Playbook')), eq(playbooks.workspaceId, workspaceId))).limit(1);
    if (!pb) throw new BadRequestException('Playbook not found in this workspace');
  }
}

// ───────────── portal ─────────────

const SLUG_FALLBACK = 'legal';

export async function ensurePortal(workspaceId: string): Promise<PortalRow> {
  const db = getDb();
  const [existing] = await db.select().from(intakePortals).where(eq(intakePortals.workspaceId, workspaceId)).limit(1);
  if (existing) return existing;
  const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const base = (ws?.name ?? SLUG_FALLBACK).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || SLUG_FALLBACK;
  let slug = `${base}-${randomBytes(3).toString('hex')}`;
  for (let i = 0; i < 4; i++) {
    const [taken] = await db.select({ w: intakePortals.workspaceId }).from(intakePortals).where(eq(intakePortals.slug, slug)).limit(1);
    if (!taken) break;
    slug = `${base}-${randomBytes(3).toString('hex')}`;
  }
  const [row] = await db.insert(intakePortals).values({ workspaceId, slug, enabled: false, title: 'Request help from Legal', intro: '', allowedDomains: [] })
    .onConflictDoNothing().returning();
  if (row) return row;
  const [again] = await db.select().from(intakePortals).where(eq(intakePortals.workspaceId, workspaceId)).limit(1);
  return again!;
}

export function portalDTO(p: PortalRow): IntakePortalDTO {
  return {
    enabled: p.enabled, slug: p.slug, title: p.title, intro: p.intro, allowedDomains: p.allowedDomains ?? [],
    publicPath: `/portal/${p.slug}`,
    autoReplyTypeIds: autoReplyTypeIds(p),
  };
}

/** Find an enabled portal by its public slug (case-insensitive). */
export async function findEnabledPortal(slug: string): Promise<PortalRow | null> {
  if (!/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(slug) || slug.length > 60) return null;
  const [row] = await getDb().select().from(intakePortals).where(eq(intakePortals.slug, slug.toLowerCase())).limit(1);
  return row && row.enabled ? row : null;
}

const SEED_TYPES: Array<Omit<typeof intakeRequestTypes.$inferInsert, 'id' | 'workspaceId'>> = [
  {
    name: 'NDA review',
    description: 'Non-disclosure agreements with customers, vendors or partners.',
    fields: [
      { key: 'counterparty', label: 'Counterparty', type: 'text', required: true },
      { key: 'purpose', label: 'Purpose of sharing information', type: 'textarea', required: true },
      { key: 'draft', label: 'Draft NDA (if you have one)', type: 'file', required: false },
    ],
    route: { kind: 'contract_review' },
    slaHours: 48, sortOrder: 10,
  },
  {
    name: 'Vendor agreement or DPA',
    description: 'Vendor terms and data processing agreements checked against approved positions.',
    fields: [
      { key: 'vendor', label: 'Vendor name', type: 'text', required: true },
      { key: 'personal_data', label: 'Will the vendor process personal data?', type: 'select', required: true, options: ['Yes', 'No', 'Not sure'] },
      { key: 'contract', label: 'Vendor contract', type: 'file', required: true },
    ],
    route: { kind: 'contract_review' },
    slaHours: 72, sortOrder: 20,
  },
  {
    name: 'Policy question',
    description: 'Questions about internal policy, HR rules or obligations that cross borders.',
    fields: [
      { key: 'topic', label: 'Topic', type: 'text', required: true },
      { key: 'countries', label: 'Countries involved', type: 'text', required: false },
    ],
    route: { kind: 'lawyer' },
    slaHours: 120, sortOrder: 30,
  },
  {
    name: 'Marketing claim approval',
    description: 'Advertising and marketing claims that need legal sign-off before publication.',
    fields: [
      { key: 'claim', label: 'The claim, exactly as it will appear', type: 'textarea', required: true },
      { key: 'channel', label: 'Where it will appear', type: 'select', required: true, options: ['Website', 'Advertising', 'Social media', 'Sales material', 'Other'] },
    ],
    route: { kind: 'lawyer' },
    slaHours: 24, sortOrder: 40,
  },
];

/** The first GET of request types seeds four example types, once per workspace. */
export async function ensureSeedTypes(workspaceId: string): Promise<void> {
  const portal = await ensurePortal(workspaceId);
  if (meta(portal).seeded === true) return;
  const db = getDb();
  await db.insert(intakeRequestTypes).values(SEED_TYPES.map((t) => ({ ...t, workspaceId })));
  await db.update(intakePortals).set({ metadata: { ...meta(portal), seeded: true } }).where(eq(intakePortals.workspaceId, workspaceId));
}

// ───────────── types, rules and fields ─────────────

/** Field keys must be unique and select fields need options. */
export function assertFields(fields: IntakeFieldDTO[]): void {
  const keys = new Set<string>();
  for (const f of fields) {
    if (keys.has(f.key)) throw new BadRequestException(`Field key "${f.key}" is used twice`);
    keys.add(f.key);
    if (f.type === 'select' && !(f.options?.length)) throw new BadRequestException(`Select field "${f.label}" needs at least one option`);
  }
}

export function routeDTO(r: Partial<IntakeRouteDTO> | null | undefined): IntakeRouteDTO | null {
  if (!r || !r.kind) return null;
  return { kind: r.kind, workflowId: r.workflowId ?? null, playbookId: r.playbookId ?? null, autoRun: r.autoRun === true };
}

export function fieldsOf(row: { fields: unknown }): IntakeFieldDTO[] {
  return (Array.isArray(row.fields) ? row.fields : []) as IntakeFieldDTO[];
}

export function typeDTO(row: TypeRow, names: Map<string, string>, openCount: number): IntakeTypeDTO {
  return {
    id: row.id, name: row.name, description: row.description, fields: fieldsOf(row), public: row.public,
    route: routeDTO(row.route) ?? { kind: 'lawyer', workflowId: null, playbookId: null, autoRun: false },
    defaultAssigneeId: row.defaultAssigneeId, defaultAssigneeName: row.defaultAssigneeId ? names.get(row.defaultAssigneeId) ?? null : null,
    defaultReviewerId: row.defaultReviewerId, defaultReviewerName: row.defaultReviewerId ? names.get(row.defaultReviewerId) ?? null : null,
    slaHours: row.slaHours, active: row.active, sortOrder: row.sortOrder, openCount,
  };
}

export async function userNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (!wanted.length) return out;
  const rows = await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted));
  for (const r of rows) out.set(r.id, r.name);
  return out;
}

export async function typeNames(workspaceId: string, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  if (!wanted.length) return out;
  const rows = await getDb().select({ id: intakeRequestTypes.id, name: intakeRequestTypes.name }).from(intakeRequestTypes)
    .where(and(eq(intakeRequestTypes.workspaceId, workspaceId), inArray(intakeRequestTypes.id, wanted)));
  for (const r of rows) out.set(r.id, r.name);
  return out;
}

export function ruleDTO(r: RuleRow, typeName: string | null): IntakeRuleDTO {
  const a = (r.action ?? {}) as RuleRow['action'];
  return {
    id: r.id, typeId: r.typeId, typeName, name: r.name, priority: r.priority,
    conditions: (r.conditions ?? []) as IntakeRuleDTO['conditions'],
    action: {
      assigneeId: a.assigneeId ?? null, reviewerId: a.reviewerId ?? null, priority: (a.priority ?? null) as IntakePriorityLevel | null,
      route: routeDTO(a.route), escalateTo: a.escalateTo ?? [],
    },
    active: r.active,
  };
}

// ───────────── requests: DTOs ─────────────

/** The deadline in effect (shared with the worker's escalation tick). */
export const slaDeadline = intakeDeadline;

export async function summaries(rows: RequestRow[]): Promise<IntakeRequestSummaryDTO[]> {
  if (!rows.length) return [];
  const db = getDb();
  const typeIds = rows.map((r) => r.typeId);
  const types = rows.some((r) => r.typeId)
    ? await db.select({ id: intakeRequestTypes.id, name: intakeRequestTypes.name, slaHours: intakeRequestTypes.slaHours })
      .from(intakeRequestTypes).where(inArray(intakeRequestTypes.id, typeIds.filter((x): x is string => !!x)))
    : [];
  const typeById = new Map(types.map((t) => [t.id, t]));
  const names = await userNames(rows.flatMap((r) => [r.assigneeId, r.reviewerId]));
  const now = Date.now();
  return rows.map((r) => {
    const t = r.typeId ? typeById.get(r.typeId) : undefined;
    const deadline = slaDeadline(r, t?.slaHours ?? null);
    const open = !CLOSED_STATUSES.includes(r.status);
    // Phase 13 — L1: the requester's date beside the SLA target; a conflict when the SLA alone would be too late.
    const needed = intakeNeededByDate(r.metadata);
    const slaOnly = t?.slaHours ? new Date(new Date(r.createdAt).getTime() + t.slaHours * 3_600_000) : null;
    const neededBy = typeof meta(r).neededBy === 'string' && needed ? (meta(r).neededBy as string) : null;
    return {
      id: r.id, reference: r.reference, title: r.title,
      typeId: r.typeId, typeName: t?.name ?? null,
      requesterName: r.requesterName, requesterEmail: r.requesterEmail, requesterUserId: r.requesterUserId,
      channel: r.channel as IntakeChannelName, status: r.status, priority: r.priority,
      assigneeId: r.assigneeId, assigneeName: r.assigneeId ? names.get(r.assigneeId) ?? null : null,
      reviewerId: r.reviewerId, reviewerName: r.reviewerId ? names.get(r.reviewerId) ?? null : null,
      dueAt: iso(r.dueAt), slaDueAt: iso(deadline),
      slaBreached: open && !!deadline && deadline.getTime() < now,
      escalatedAt: typeof meta(r).escalatedAt === 'string' ? (meta(r).escalatedAt as string) : null,
      neededBy,
      neededByConflict: !!needed && !!slaOnly && needed.getTime() < slaOnly.getTime(),
      createdAt: iso(r.createdAt)!, updatedAt: iso(r.updatedAt)!, resolvedAt: iso(r.resolvedAt),
    };
  });
}

export function messageDTO(m: typeof intakeMessages.$inferSelect): IntakeMessageDTO {
  return {
    id: m.id, authorName: m.authorName, fromRequester: m.fromRequester, fromAgent: m.fromAgent, internal: m.internal,
    body: m.body, createdAt: iso(m.createdAt)!,
  };
}

export async function attachmentRows(workspaceId: string, requestId: string) {
  return getDb().select({ id: files.id, name: files.name, sizeBytes: files.sizeBytes, mimeType: files.mimeType, ext: files.ext })
    .from(files)
    .where(and(eq(files.workspaceId, workspaceId), sql`${files.metadata}->>'intakeRequestId' = ${requestId}`))
    .orderBy(files.createdAt);
}

export async function requestDetail(auth: AuthContext, row: RequestRow): Promise<IntakeRequestDetailDTO> {
  const db = getDb();
  const [summary] = await summaries([row]);
  const team = isTeam(auth);
  const [type] = row.typeId
    ? await db.select().from(intakeRequestTypes).where(eq(intakeRequestTypes.id, row.typeId)).limit(1)
    : [];
  const m = meta(row);
  const msgRows = await db.select().from(intakeMessages).where(eq(intakeMessages.requestId, row.id))
    .orderBy(intakeMessages.createdAt).limit(500);
  const atts = await attachmentRows(row.workspaceId, row.id);
  const route = routeDTO((m.route ?? type?.route) as Partial<IntakeRouteDTO> | undefined);
  return {
    ...summary!,
    description: row.description,
    answers: (row.answers ?? {}) as Record<string, unknown>,
    fields: type ? fieldsOf(type) : [],
    triage: team ? ((row.triage ?? null) as IntakeTriageDTO | null) : null,
    draftResolution: team && typeof m.draftResolution === 'string' ? m.draftResolution : null,
    resolution: row.resolution,
    route,
    messages: msgRows.filter((x) => team || !x.internal).map(messageDTO),
    attachments: atts.map((a): IntakeAttachmentDTO => ({ id: a.id, name: a.name, sizeBytes: Number(a.sizeBytes), mimeType: a.mimeType })),
    links: {
      agentRunId: row.agentRunId, contractId: row.contractId, matterId: row.matterId, playbookId: row.playbookId, workflowId: row.workflowId,
    },
    viewerIsRequester: row.requesterUserId === auth.user.id,
    canManage: team,
    agentDrafts: team ? agentDrafts(row) : [],
    routeProblem: team && typeof m.routeProblem === 'string' ? m.routeProblem : null,
    awaitingAttachments: m.awaitingAttachments === true,
  };
}

// ───────────── requests: writes ─────────────

/** Next human reference for the workspace ("REQ-0042"). A unique index rejects a race; callers retry. */
export async function nextReference(workspaceId: string): Promise<string> {
  const [{ n }] = await getDb().select({ n: sql<number>`count(*)::int` }).from(intakeRequests)
    .where(eq(intakeRequests.workspaceId, workspaceId));
  return `REQ-${String(n + 1).padStart(4, '0')}`;
}

export async function insertRequest(values: Omit<typeof intakeRequests.$inferInsert, 'reference'>): Promise<RequestRow> {
  const db = getDb();
  for (let attempt = 0; ; attempt++) {
    const reference = await nextReference(values.workspaceId);
    try {
      const [row] = await db.insert(intakeRequests).values({ ...values, reference }).returning();
      return row!;
    } catch (e) {
      if (!isUniqueViolation(e) || attempt >= 3) throw e;
    }
  }
}

/** Checks the format of the answers for a type (options, dates, numbers). Missing required details are left to triage. */
export function answersFor(type: TypeRow, raw: Record<string, unknown>): { answers: Record<string, unknown>; fields: IntakeFieldDTO[] } {
  const fields = fieldsOf(type);
  const { answers, issues } = ai().normalizeIntakeAnswers(fields, raw);
  if (issues.length) throw new BadRequestException(issues.map((i) => i.message).join('; '));
  return { answers, fields };
}

export function assertUploadsAllowed(uploaded: Express.Multer.File[] | undefined, maxFiles: number): Express.Multer.File[] {
  const list = uploaded ?? [];
  if (list.length > maxFiles) throw new BadRequestException(`Attach at most ${maxFiles} files`);
  for (const f of list) {
    const name = uploadName(f);
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) throw new BadRequestException(`${name}: this file type is not supported`);
    if (f.size > INTAKE_PUBLIC_MAX_FILE_BYTES) throw new BadRequestException(`${name} is larger than 25 MB`);
  }
  return list;
}

/** Stores attachments (encrypted, no project), tags them with the request, and queues ingestion. */
export async function saveIntakeFiles(a: {
  workspaceId: string; uploaderId: string; requestId: string; uploaded: Express.Multer.File[];
}): Promise<number> {
  let saved = 0;
  for (const f of a.uploaded) {
    let row: typeof files.$inferSelect;
    try {
      row = await retrieval().saveUpload({
        workspaceId: a.workspaceId, userId: a.uploaderId, projectId: null, folderId: null, threadId: null,
        name: uploadName(f), mimeType: f.mimetype || 'application/octet-stream', buffer: f.buffer,
      });
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const e = err as Error & { statusCode?: number };
      if (e.statusCode === 400 || e.name === 'UploadValidationError') throw new BadRequestException(e.message);
      throw err;
    }
    await getDb().update(files).set({ metadata: { ...(row.metadata ?? {}), intakeRequestId: a.requestId } }).where(eq(files.id, row.id));
    try { await enqueueIngest({ fileId: row.id }); } catch (e) { logger.error(`ingest enqueue failed for ${row.id}: ${(e as Error).message}`); }
    saved++;
  }
  return saved;
}

export async function postMessage(a: {
  requestId: string; authorUserId: string | null; authorName: string; fromRequester: boolean; fromAgent: boolean; internal: boolean; body: string;
}): Promise<typeof intakeMessages.$inferSelect> {
  const [m] = await getDb().insert(intakeMessages).values({
    requestId: a.requestId, authorUserId: a.authorUserId, authorName: a.authorName.slice(0, 120),
    fromRequester: a.fromRequester, fromAgent: a.fromAgent, internal: a.internal, body: a.body.slice(0, 10_000),
  }).returning();
  return m!;
}

const publishFn = (uid: string, row: NotificationRow) => publish(channel.notifications(uid), { type: 'notification', notification: row });

/** In-app notifications; never throws. */
export async function notifyUsers(a: { workspaceId: string; userIds: Array<string | null | undefined>; kind: string; title: string; body?: string; link?: string }): Promise<void> {
  const ids = [...new Set(a.userIds.filter((x): x is string => !!x))];
  if (!ids.length) return;
  try {
    await notify({ workspaceId: a.workspaceId, userIds: ids, kind: a.kind, title: a.title, body: a.body ?? '', link: a.link ?? null }, publishFn);
  } catch (e) {
    logger.warn(`notify ${a.kind} failed: ${(e as Error).message}`);
  }
}

/** Live update for the queue and detail pages. Never throws. */
/** A new request is in (attachments saved): live queue update plus the `intake.request_created` domain event. */
export async function announceNewRequest(row: RequestRow): Promise<void> {
  await publishIntake(row.workspaceId, row.id, 'new');
  await emitDomainEvent(row.workspaceId, 'intake.request_created', { type: 'intake_request', id: row.id }, {
    reference: row.reference, title: row.title, channel: row.channel, typeId: row.typeId,
  });
}
export async function publishIntake(workspaceId: string, requestId: string, status: IntakeRequestStatus): Promise<void> {
  try {
    await publish(channel.intake(workspaceId), { type: 'intake.request', requestId, status });
  } catch (e) {
    logger.warn(`publish intake failed: ${(e as Error).message}`);
  }
}

/** Queue a triage or route job. Throws when Redis is unavailable so the caller can report it. */
export async function queueIntake(requestId: string, action: 'triage' | 'run'): Promise<void> {
  try {
    await enqueueIntake({ requestId, action });
  } catch (e) {
    throw new HttpException({ statusCode: 503, message: 'The intake queue is unavailable. Try again shortly.' }, 503);
  }
}

/** Audit for anonymous (public portal) actions. The user is null. */
export async function auditAnonymous(workspaceId: string, action: 'intake.submit' | 'intake.message', requestId: string, metadata: Record<string, unknown>): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({
      workspaceId, userId: null, action, resourceType: 'intake_request', resourceId: requestId, metadata, ip: null,
    });
  } catch (e) {
    logger.warn(`audit ${action} failed: ${(e as Error).message}`);
  }
}

export function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newStatusToken(): string {
  return randomBytes(24).toString('base64url');
}

/** The request behind a private status-link token, or null. Malformed tokens never reach the database. */
export async function requestByToken(token: string): Promise<RequestRow | null> {
  if (!PUBLIC_TOKEN_RE.test(token)) return null;
  const [row] = await getDb().select().from(intakeRequests).where(eq(intakeRequests.accessTokenHash, sha256(token))).limit(1);
  return row ?? null;
}

/** Requester-facing view of a portal or member request: no triage, no internal notes, no assignee emails. */
export async function publicRequestDTO(row: RequestRow): Promise<PublicIntakeRequestDTO> {
  const db = getDb();
  const [type] = row.typeId
    ? await db.select({ name: intakeRequestTypes.name }).from(intakeRequestTypes).where(eq(intakeRequestTypes.id, row.typeId)).limit(1)
    : [];
  const msgs = await db.select().from(intakeMessages)
    .where(and(eq(intakeMessages.requestId, row.id), eq(intakeMessages.internal, false)))
    .orderBy(intakeMessages.createdAt).limit(500);
  const atts = await attachmentRows(row.workspaceId, row.id);
  return {
    reference: row.reference,
    title: row.title,
    typeName: type?.name ?? null,
    requesterName: row.requesterName,
    status: row.status,
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
    resolution: row.resolution,
    resolvedAt: iso(row.resolvedAt),
    messages: msgs.map((m) => ({
      id: m.id,
      authorName: m.fromRequester ? row.requesterName : m.fromAgent ? 'Intake assistant' : 'Legal team',
      fromRequester: m.fromRequester,
      fromAgent: m.fromAgent,
      body: m.body,
      createdAt: iso(m.createdAt)!,
    })),
    attachments: atts.map((a) => ({ name: a.name, sizeBytes: Number(a.sizeBytes) })),
    canReply: !CLOSED_STATUSES.includes(row.status),
  };
}

export function triageDTO(t: unknown): IntakeTriageDTO | null {
  return (t ?? null) as IntakeTriageDTO | null;
}

export function publicTypes(types: TypeRow[]): Array<{ id: string; name: string; description: string; fields: IntakeFieldDTO[] }> {
  return types.filter((t) => t.active && t.public).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((t) => ({ id: t.id, name: t.name, description: t.description, fields: fieldsOf(t) }));
}

// ───────────── Phase 13 — L1: AI drafts to requesters, auto-reply setting, "Needed by", status-link email ─────────────

export function autoReplyTypeIds(p: PortalRow): string[] {
  const v = meta(p).autoReplyTypeIds;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** AI-written messages to the requester held for a lawyer (request metadata.agentDrafts). */
export function agentDrafts(row: RequestRow): IntakeAgentDraftDTO[] {
  const v = meta(row).agentDrafts;
  if (!Array.isArray(v)) return [];
  return v.filter((d): d is IntakeAgentDraftDTO => !!d && typeof (d as IntakeAgentDraftDTO).id === 'string' && typeof (d as IntakeAgentDraftDTO).body === 'string')
    .map((d) => ({ id: d.id, body: d.body, kind: d.kind === 'questions' ? 'questions' : 'update', createdAt: d.createdAt }));
}

/** Test hook (never in production): status-link emails that would have been sent. */
export const intakeStatusLinkOutbox: { to: string; reference: string; url: string }[] = [];

/**
 * Emails the requester their reference and private status link through the workspace email channel. Never throws;
 * returns true when the message was handed to the transport (the confirmation page says so).
 */
export async function emailStatusLink(a: { to: string; name: string; reference: string; title: string; url: string; portalTitle: string }): Promise<boolean> {
  if (process.env.NODE_ENV !== 'production') {
    intakeStatusLinkOutbox.push({ to: a.to, reference: a.reference, url: a.url });
    if (intakeStatusLinkOutbox.length > 200) intakeStatusLinkOutbox.shift();
  }
  try {
    const mail = ai();
    const { transport } = mail.channelsEmailTransport();
    await transport.send({
      from: mail.channelsEmailFrom(), to: a.to, replyTo: null, subject: `${a.reference}: we received your request`,
      text: [
        `Hello ${a.name},`, '',
        `${a.portalTitle} received your request "${a.title}" (reference ${a.reference}).`, '',
        'Follow it, answer questions from the legal team and read the outcome at this private link:', '',
        a.url, '',
        'Keep this email: anyone with the link can see the request. If you did not submit it, ignore this email.',
      ].join('\n'),
      messageId: mail.channelsMessageId(mail.channelsNewOutboundId()),
    });
    return true;
  } catch (e) {
    logger.warn(`status link email failed: ${(e as Error).message.slice(0, 200)}`);
    return false;
  }
}
