// Phase 3 — Intake: zod request schemas and response DTOs (Intake agent, see docs/04-phase3-contracts.md).
import { z } from 'zod';

// ---------- Enums ----------
export const INTAKE_REQUEST_STATUSES = ['new', 'triage', 'waiting_on_requester', 'in_progress', 'in_review', 'resolved', 'closed'] as const;
export type IntakeRequestStatus = (typeof INTAKE_REQUEST_STATUSES)[number];

export const INTAKE_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type IntakePriorityLevel = (typeof INTAKE_PRIORITIES)[number];

export const INTAKE_CHANNELS = ['portal', 'web', 'email', 'api'] as const;
export type IntakeChannelName = (typeof INTAKE_CHANNELS)[number];

export const INTAKE_FIELD_TYPES = ['text', 'textarea', 'select', 'date', 'number', 'file', 'checkbox'] as const;
export type IntakeFieldType = (typeof INTAKE_FIELD_TYPES)[number];

export const INTAKE_ROUTE_KINDS = ['lawyer', 'agent', 'contract_review'] as const;
export type IntakeRouteKind = (typeof INTAKE_ROUTE_KINDS)[number];

export const INTAKE_CONDITION_OPS = ['equals', 'not_equals', 'contains', 'gt', 'lt', 'in'] as const;
export type IntakeConditionOp = (typeof INTAKE_CONDITION_OPS)[number];

/** Queue tabs: triage = new, triage, waiting; mine = assigned to or reviewed by me; resolved = resolved or closed. */
export const INTAKE_QUEUE_VIEWS = ['triage', 'mine', 'all', 'resolved'] as const;
export type IntakeQueueView = (typeof INTAKE_QUEUE_VIEWS)[number];

/** Public portal limits (also enforced by the API). */
export const INTAKE_PUBLIC_MAX_FILES = 5;
export const INTAKE_PUBLIC_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const INTAKE_MAX_ANSWER_CHARS = 5000;

const uuid = () => z.string().uuid();
const trimmed = (max: number) => z.string().trim().max(max);

// ---------- Field and route definitions ----------
export const IntakeFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Field keys use lowercase letters, digits and underscores'),
  label: z.string().trim().min(1).max(120),
  type: z.enum(INTAKE_FIELD_TYPES),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  help: trimmed(300).optional(),
});

export interface IntakeFieldDTO {
  key: string;
  label: string;
  type: IntakeFieldType;
  required: boolean;
  options?: string[];
  help?: string;
}

export const IntakeRouteSchema = z.object({
  kind: z.enum(INTAKE_ROUTE_KINDS),
  workflowId: uuid().nullable().optional(),
  playbookId: uuid().nullable().optional(),
  autoRun: z.boolean().optional(),
});

export interface IntakeRouteDTO {
  kind: IntakeRouteKind;
  workflowId: string | null;
  playbookId: string | null;
  autoRun: boolean;
}

// ---------- Portal settings (admin) ----------
export const IntakePortalSchema = z.object({
  enabled: z.boolean(),
  slug: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/, 'Use letters, numbers and single hyphens'),
  title: z.string().trim().min(1).max(120),
  intro: trimmed(1000).default(''),
  allowedDomains: z.array(z.string().trim().max(253).regex(/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, 'Enter a domain such as example.com')).max(50).default([]),
  /**
   * Phase 13 — L1: request types whose AI-written messages may go to the requester without a lawyer approving them
   * (only while the request has no risk flags and normal or low priority). Default none: every AI message is a draft.
   * Omitted = unchanged.
   */
  autoReplyTypeIds: z.array(uuid()).max(100).optional(),
});

export interface IntakePortalDTO {
  enabled: boolean;
  slug: string;
  title: string;
  intro: string;
  allowedDomains: string[];
  /** Path of the public form, e.g. /portal/acme-legal. */
  publicPath: string;
  /** Phase 13 — L1: types allowed to auto-reply (see IntakePortalSchema). */
  autoReplyTypeIds: string[];
}

// ---------- Request types (admin) ----------
export const CreateIntakeTypeSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: trimmed(1000).default(''),
  fields: z.array(IntakeFieldSchema).max(40).default([]),
  public: z.boolean().default(true),
  route: IntakeRouteSchema.default({ kind: 'lawyer' }),
  defaultAssigneeId: uuid().nullable().optional(),
  defaultReviewerId: uuid().nullable().optional(),
  slaHours: z.number().int().min(1).max(24 * 365).nullable().optional(),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export const UpdateIntakeTypeSchema = CreateIntakeTypeSchema.partial();

export interface IntakeTypeDTO {
  id: string;
  name: string;
  description: string;
  fields: IntakeFieldDTO[];
  public: boolean;
  route: IntakeRouteDTO;
  defaultAssigneeId: string | null;
  defaultAssigneeName: string | null;
  defaultReviewerId: string | null;
  defaultReviewerName: string | null;
  slaHours: number | null;
  active: boolean;
  sortOrder: number;
  /** Requests not yet resolved or closed. */
  openCount: number;
}

// ---------- Routing rules (admin) ----------
/** Condition fields: `type`, `priority`, `title`, `requester.email`, `requester.domain`, or `answers.<key>`. */
export const IntakeConditionSchema = z.object({
  field: z.string().trim().min(1).max(120),
  op: z.enum(INTAKE_CONDITION_OPS),
  value: z.union([z.string().max(500), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]),
});

export const IntakeRuleActionSchema = z.object({
  assigneeId: uuid().nullable().optional(),
  reviewerId: uuid().nullable().optional(),
  priority: z.enum(INTAKE_PRIORITIES).optional(),
  route: IntakeRouteSchema.optional(),
  escalateTo: z.array(uuid()).max(10).optional(),
});

export const CreateIntakeRuleSchema = z.object({
  typeId: uuid().nullable().optional(),
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().min(0).max(10_000).default(100),
  conditions: z.array(IntakeConditionSchema).max(10).default([]),
  action: IntakeRuleActionSchema.default({}),
  active: z.boolean().default(true),
});
export const UpdateIntakeRuleSchema = CreateIntakeRuleSchema.partial();

export interface IntakeConditionDTO { field: string; op: IntakeConditionOp; value: string | number | boolean | string[] }
export interface IntakeRuleActionDTO {
  assigneeId: string | null;
  reviewerId: string | null;
  priority: IntakePriorityLevel | null;
  route: IntakeRouteDTO | null;
  escalateTo: string[];
}
export interface IntakeRuleDTO {
  id: string;
  typeId: string | null;
  typeName: string | null;
  name: string;
  priority: number;
  conditions: IntakeConditionDTO[];
  action: IntakeRuleActionDTO;
  active: boolean;
}

// ---------- Requests ----------
/** One answer value. Keys must match a field of the type. */
export const IntakeAnswerValueSchema = z.union([z.string().max(INTAKE_MAX_ANSWER_CHARS), z.number(), z.boolean(), z.null()]);
export const IntakeAnswersSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  IntakeAnswerValueSchema,
).refine((o) => Object.keys(o).length <= 60, 'Too many answers').default({});

/** Member submission (JSON body, or the multipart fields with `answers` as a JSON string). */
/** Phase 13 — L1: optional "Needed by" date (YYYY-MM-DD) the requester gives; it feeds the SLA deadline. */
export const IntakeNeededBySchema = z.preprocess(
  (v) => (v === '' || v === null ? undefined : v),
  z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-12-31')
    .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'Enter a valid date').optional(),
);

export const CreateIntakeRequestSchema = z.object({
  typeId: uuid(),
  title: z.string().trim().min(1).max(200),
  description: trimmed(10_000).default(''),
  answers: IntakeAnswersSchema,
  neededBy: IntakeNeededBySchema,
});
export type CreateIntakeRequestInput = z.infer<typeof CreateIntakeRequestSchema>;

/** Public portal submission (multipart fields; up to INTAKE_PUBLIC_MAX_FILES files). */
export const PublicIntakeSubmitSchema = CreateIntakeRequestSchema.extend({
  requesterName: z.string().trim().min(1).max(120),
  requesterEmail: z.string().trim().max(254).email(),
});
export type PublicIntakeSubmitInput = z.infer<typeof PublicIntakeSubmitSchema>;

export const UpdateIntakeRequestSchema = z.object({
  status: z.enum(INTAKE_REQUEST_STATUSES).optional(),
  priority: z.enum(INTAKE_PRIORITIES).optional(),
  assigneeId: uuid().nullable().optional(),
  reviewerId: uuid().nullable().optional(),
  typeId: uuid().nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
});

export const IntakeMessageSchema = z.object({
  body: z.string().trim().min(1).max(10_000),
  internal: z.boolean().default(false),
});
/** Requester reply on the public status page. */
export const PublicIntakeReplySchema = z.object({ body: z.string().trim().min(1).max(5000) });
export const ResolveIntakeRequestSchema = z.object({ resolution: z.string().trim().min(1).max(10_000) });

export const IntakeQuerySchema = z.object({
  view: z.enum(INTAKE_QUEUE_VIEWS).optional(),
  status: z.enum(INTAKE_REQUEST_STATUSES).optional(),
  /** 'me' | 'unassigned' | a member id */
  assignee: z.string().max(40).optional(),
  typeId: uuid().optional(),
  priority: z.enum(INTAKE_PRIORITIES).optional(),
  q: z.string().trim().max(200).optional(),
});

export interface IntakeTriageDTO {
  summary: string;
  suggestedTypeId: string | null;
  suggestedTypeName: string | null;
  priority: IntakePriorityLevel;
  riskFlags: string[];
  missingDetails: string[];
  /** Name of the routing rule that matched, if any. */
  ruleName: string | null;
  triagedAt: string;
}

export interface IntakeMemberDTO { id: string; name: string }

export interface IntakeRequestSummaryDTO {
  id: string;
  reference: string;
  title: string;
  typeId: string | null;
  typeName: string | null;
  requesterName: string;
  requesterEmail: string;
  requesterUserId: string | null;
  channel: IntakeChannelName;
  status: IntakeRequestStatus;
  priority: IntakePriorityLevel;
  assigneeId: string | null;
  assigneeName: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  dueAt: string | null;
  /** The deadline in effect: dueAt, else createdAt plus the type's SLA. Null when neither is set. */
  slaDueAt: string | null;
  slaBreached: boolean;
  escalatedAt: string | null;
  /** Phase 13 — L1: the date the requester needs it by (YYYY-MM-DD), if given. */
  neededBy: string | null;
  /** The requested date falls before the type's SLA target: the SLA alone would miss it. */
  neededByConflict: boolean;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface IntakeMessageDTO {
  id: string;
  authorName: string;
  fromRequester: boolean;
  fromAgent: boolean;
  internal: boolean;
  body: string;
  createdAt: string;
}

export interface IntakeAttachmentDTO { id: string; name: string; sizeBytes: number; mimeType: string }

export interface IntakeRequestDetailDTO extends IntakeRequestSummaryDTO {
  description: string;
  answers: Record<string, unknown>;
  fields: IntakeFieldDTO[];
  /** Internal only: null for requesters. */
  triage: IntakeTriageDTO | null;
  /** Agent output held for review before it is sent as the resolution. Internal only. */
  draftResolution: string | null;
  resolution: string | null;
  route: IntakeRouteDTO | null;
  messages: IntakeMessageDTO[];
  attachments: IntakeAttachmentDTO[];
  links: { agentRunId: string | null; contractId: string | null; matterId: string | null; playbookId: string | null; workflowId: string | null };
  /** The caller submitted this request. */
  viewerIsRequester: boolean;
  /** The caller can change the request (internal team, not a viewer). */
  canManage: boolean;
  /** Phase 13 — L1: AI-written messages to the requester waiting for a lawyer to approve, edit or discard. Internal only. */
  agentDrafts: IntakeAgentDraftDTO[];
  /** Phase 13 — L1: why automatic routing could not run (shown to the lawyer, never sent to the requester). Internal only. */
  routeProblem: string | null;
  /** Phase 13 — L1: triage waits until the attachments have been processed. */
  awaitingAttachments: boolean;
}

export interface IntakeAgentDraftDTO {
  id: string;
  body: string;
  /** 'questions' asks for missing details (approving sets "Waiting for requester"); 'update' is a status note. */
  kind: 'questions' | 'update';
  createdAt: string;
}

export const ApproveAgentDraftSchema = z.object({ body: z.string().trim().min(1).max(10_000).optional() });

export interface IntakeSubmitResultDTO { id: string; reference: string }

// ---------- Public portal (no session) ----------
export interface PublicIntakePortalDTO {
  slug: string;
  title: string;
  intro: string;
  types: { id: string; name: string; description: string; fields: IntakeFieldDTO[] }[];
  maxFiles: number;
  maxFileBytes: number;
}

/** Returned once, on submit. The token is never shown again. */
/** Phase 13 — L1: the private status link is also emailed to the requester (`emailed` = the email was handed to the transport). */
export interface PublicIntakeSubmitResultDTO { reference: string; statusToken: string; emailed: boolean }

export interface PublicIntakeRequestDTO {
  reference: string;
  title: string;
  typeName: string | null;
  requesterName: string;
  status: IntakeRequestStatus;
  createdAt: string;
  updatedAt: string;
  resolution: string | null;
  resolvedAt: string | null;
  /** Requester-visible messages only (no internal notes). */
  messages: { id: string; authorName: string; fromRequester: boolean; fromAgent: boolean; body: string; createdAt: string }[];
  attachments: { name: string; sizeBytes: number }[];
  /** False once the request is resolved or closed. */
  canReply: boolean;
}

/** Realtime event on channel.intake(workspaceId). */
export interface IntakeRequestEvent { type: 'intake.request'; requestId: string; status: IntakeRequestStatus }

/** The deadline in effect: the explicit due date, else created plus the type's SLA. Shared by the API (DTOs) and the worker (escalation). */
export function intakeDeadline(row: { dueAt: Date | null; createdAt: Date; metadata?: unknown }, slaHours: number | null | undefined): Date | null {
  if (row.dueAt) return new Date(row.dueAt);
  const sla = slaHours && slaHours > 0 ? new Date(new Date(row.createdAt).getTime() + slaHours * 3_600_000) : null;
  // Phase 13 — L1: the requester's "Needed by" date (end of that day, UTC) wins when it is earlier than the SLA target.
  const needed = intakeNeededByDate(row.metadata);
  if (needed && (!sla || needed.getTime() < sla.getTime())) return needed;
  return sla;
}

/** The end (23:59:59 UTC) of the requester's "Needed by" date stored in request metadata, or null. */
export function intakeNeededByDate(metadata: unknown): Date | null {
  const v = (metadata as { neededBy?: unknown } | null | undefined)?.neededBy;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T23:59:59Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
