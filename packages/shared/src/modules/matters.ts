// Phase 2 — owned by the Matters agent. Zod request schemas + response DTOs for matters,
// tasks, matter templates, comments and notifications.
import { z } from 'zod';
import type { AgentRunStatus, WorkspaceRole } from '../enums.js';

// ───────────────────────── Enums ─────────────────────────

export const MATTER_STATUSES = ['open', 'on_hold', 'closed'] as const;
export type MatterStatus = (typeof MATTER_STATUSES)[number];

export const MATTER_PHASE_STATUSES = ['not_started', 'active', 'done'] as const;
export type MatterPhaseStatus = (typeof MATTER_PHASE_STATUSES)[number];

export const MATTER_TASK_STATUSES = ['todo', 'in_progress', 'in_review', 'done', 'blocked'] as const;
export type MatterTaskStatus = (typeof MATTER_TASK_STATUSES)[number];

/** user = internal member, client = external guest user, agent = runs a workflow / agent task. */
export const MATTER_ASSIGNEE_TYPES = ['user', 'agent', 'client'] as const;
export type MatterAssigneeType = (typeof MATTER_ASSIGNEE_TYPES)[number];

export const MATTER_REVIEW_STATUSES = ['pending', 'approved', 'changes_requested'] as const;
export type MatterReviewStatus = (typeof MATTER_REVIEW_STATUSES)[number];

export const COMMENT_RESOURCE_TYPES = ['task', 'matter', 'contract', 'finding', 'space'] as const;
export type CommentResourceType = (typeof COMMENT_RESOURCE_TYPES)[number];

// ───────────────────────── Templates / plans ─────────────────────────

export const MatterTemplateTaskSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  title: z.string().min(1).max(300),
  description: z.string().max(4000).optional(),
  assigneeType: z.enum(MATTER_ASSIGNEE_TYPES).default('user'),
  /** Agent tasks: the system/workspace workflow to run (by name). */
  workflowName: z.string().max(200).optional(),
  reviewGate: z.boolean().optional(),
  dueOffsetDays: z.number().int().min(0).max(3650).optional(),
});
export type MatterTemplateTaskInput = z.infer<typeof MatterTemplateTaskSchema>;

export const MatterTemplateDefinitionSchema = z.object({
  phases: z.array(z.object({
    id: z.string().min(1).max(64).optional(),
    title: z.string().min(1).max(200),
    tasks: z.array(MatterTemplateTaskSchema).max(100).default([]),
  })).max(30),
});
export type MatterTemplateDefinitionInput = z.infer<typeof MatterTemplateDefinitionSchema>;

export const CreateMatterTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(''),
  practiceArea: z.string().max(120).default('General'),
  definition: MatterTemplateDefinitionSchema,
});

export const SaveMatterAsTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  practiceArea: z.string().max(120).optional(),
});

export const DraftMatterPlanSchema = z.object({
  description: z.string().min(10).max(6000),
  practiceArea: z.string().max(120).optional(),
});

// ───────────────────────── Matters ─────────────────────────

export const CreateMatterSchema = z.object({
  name: z.string().min(1).max(200),
  clientName: z.string().max(200).default(''),
  matterNumber: z.string().max(80).optional(),
  description: z.string().max(4000).default(''),
  /** Start from a system or workspace template. */
  templateId: z.string().uuid().optional(),
  /** Or from a plan (e.g. "Draft with AI"). Ignored when templateId is given. */
  plan: MatterTemplateDefinitionSchema.optional(),
  /** Link an existing Vault project… */
  projectId: z.string().uuid().optional(),
  /** …or create a new one named after the matter. */
  createProject: z.boolean().optional(),
  /** Due dates are computed from this date (ISO) + each task's dueOffsetDays. Defaults to today. */
  startDate: z.string().datetime({ offset: true }).optional(),
});

export const UpdateMatterSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  clientName: z.string().max(200).optional(),
  matterNumber: z.string().max(80).nullable().optional(),
  description: z.string().max(4000).optional(),
  status: z.enum(MATTER_STATUSES).optional(),
  projectId: z.string().uuid().nullable().optional(),
});

export const MatterListQuerySchema = z.object({
  status: z.enum(MATTER_STATUSES).optional(),
  client: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  /** Phase 11 — J (F11): page size (visible matters) and the `X-Next-Cursor` of the previous page. */
  limit: z.coerce.number().int().min(1).max(500).default(500),
  cursor: z.string().max(100).optional(),
});

export const CreateMatterPhaseSchema = z.object({ title: z.string().min(1).max(200) });
export const UpdateMatterPhaseSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  status: z.enum(MATTER_PHASE_STATUSES).optional(),
  ordinal: z.number().int().min(0).max(1000).optional(),
});

// ───────────────────────── Tasks ─────────────────────────

const isoDate = z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));

export const CreateMatterTaskSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(8000).default(''),
  phaseId: z.string().uuid().nullable().optional(),
  status: z.enum(MATTER_TASK_STATUSES).optional(),
  assigneeType: z.enum(MATTER_ASSIGNEE_TYPES).default('user'),
  assigneeUserId: z.string().uuid().nullable().optional(),
  workflowId: z.string().uuid().nullable().optional(),
  reviewGate: z.boolean().default(false),
  reviewerId: z.string().uuid().nullable().optional(),
  dueDate: isoDate.nullable().optional(),
});

export const UpdateMatterTaskSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(8000).optional(),
  phaseId: z.string().uuid().nullable().optional(),
  ordinal: z.number().int().min(0).max(100_000).optional(),
  status: z.enum(MATTER_TASK_STATUSES).optional(),
  assigneeType: z.enum(MATTER_ASSIGNEE_TYPES).optional(),
  assigneeUserId: z.string().uuid().nullable().optional(),
  workflowId: z.string().uuid().nullable().optional(),
  reviewGate: z.boolean().optional(),
  reviewerId: z.string().uuid().nullable().optional(),
  dueDate: isoDate.nullable().optional(),
});

export const ReviewMatterTaskSchema = z.object({
  decision: z.enum(['approve', 'changes']),
  note: z.string().max(4000).optional(),
});

export const RunMatterTaskSchema = z.object({
  /** Extra instructions appended to the agent task. */
  instructions: z.string().max(4000).optional(),
});

// ───────────────────────── Comments / notifications ─────────────────────────

export const CommentQuerySchema = z.object({
  resourceType: z.enum(COMMENT_RESOURCE_TYPES),
  resourceId: z.string().uuid(),
});
export const CreateCommentSchema = z.object({
  resourceType: z.enum(COMMENT_RESOURCE_TYPES),
  resourceId: z.string().uuid(),
  body: z.string().trim().min(1).max(8000),
});

export const NotificationQuerySchema = z.object({
  unread: z.enum(['0', '1', 'true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

// ───────────────────────── DTOs ─────────────────────────

export interface MatterPersonDTO { id: string; name: string; email: string; role: WorkspaceRole | null }

export interface MatterTemplateTaskDTO {
  id: string; title: string; description?: string; assigneeType: MatterAssigneeType;
  workflowName?: string; reviewGate?: boolean; dueOffsetDays?: number;
}
export interface MatterTemplateDefinitionDTO { phases: { id: string; title: string; tasks: MatterTemplateTaskDTO[] }[] }

export interface MatterTemplateDTO {
  id: string; name: string; description: string; practiceArea: string;
  /** Built-in template (read-only). */
  system: boolean;
  ownerId: string | null;
  definition: MatterTemplateDefinitionDTO;
  phaseCount: number; taskCount: number; agentTaskCount: number;
  createdAt: string;
}

/** Output of POST /matters/draft-plan (and of `draftMatterPlan` in @edura/ai). */
export interface MatterPlanDraftDTO extends MatterTemplateDefinitionDTO {
  /** Suggested matter name. */
  name: string;
  practiceArea: string;
  /** One-paragraph rationale (starts with "(mock) " in mock mode). */
  summary: string;
}

export interface MatterTaskCountsDTO { total: number; done: number; inReview: number; blocked: number; overdue: number }

export type MatterPermission = 'owner' | 'admin' | 'edit' | 'view';

export interface MatterSummaryDTO {
  id: string; name: string; matterNumber: string | null; clientName: string; description: string;
  status: MatterStatus;
  ownerId: string; ownerName: string;
  templateId: string | null; templateName: string | null;
  projectId: string | null; projectName: string | null;
  counts: MatterTaskCountsDTO;
  permission: MatterPermission;
  createdAt: string; updatedAt: string;
}

export interface MatterPhaseDTO { id: string; ordinal: number; title: string; status: MatterPhaseStatus }

export interface MatterTaskDTO {
  id: string; matterId: string; matterName: string;
  phaseId: string | null; ordinal: number;
  title: string; description: string;
  status: MatterTaskStatus;
  assigneeType: MatterAssigneeType;
  assignee: MatterPersonDTO | null;
  workflowId: string | null; workflowName: string | null;
  agentRunId: string | null; agentRunStatus: AgentRunStatus | null;
  reviewGate: boolean;
  reviewer: MatterPersonDTO | null;
  reviewStatus: MatterReviewStatus | null;
  reviewNote: string | null;
  dueDate: string | null;
  overdue: boolean;
  createdBy: string;
  /** What the caller may do with this task. */
  canEdit: boolean;
  /** Assignee-only access (e.g. a client guest): may change status, nothing else. */
  canUpdateStatus: boolean;
  canReview: boolean;
  canRun: boolean;
  createdAt: string; updatedAt: string;
}

export interface MatterDetailDTO extends MatterSummaryDTO {
  phases: MatterPhaseDTO[];
  tasks: MatterTaskDTO[];
  /** People who can be assigned (internal members and the guests of spaces this matter is shared into). */
  people: MatterPersonDTO[];
  canEdit: boolean;
}

export interface MatterContractDTO {
  id: string; title: string; counterparty: string; contractType: string; status: string; updatedAt: string;
}

export interface CommentDTO {
  id: string; resourceType: CommentResourceType; resourceId: string;
  body: string;
  author: { id: string; name: string; email: string };
  mine: boolean;
  createdAt: string;
}

export interface NotificationDTO {
  id: string; kind: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string;
}
export interface NotificationListDTO { items: NotificationDTO[]; unreadCount: number }

// ───────────────────────── Helpers ─────────────────────────

const MENTION_RE = /(^|[^A-Za-z0-9._%+-])@([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/** `@email` mentions in a comment body, lower-cased and de-duplicated, in order of appearance. */
export function parseCommentMentions(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(MENTION_RE)) {
    const email = m[2]!.replace(/\.+$/, '').toLowerCase();
    if (!out.includes(email)) out.push(email);
  }
  return out;
}

/** In-app link for a commentable resource (used by notifications). `parentId` is the matter (task) or contract (finding). */
export function commentResourceLink(type: CommentResourceType, id: string, parentId?: string | null): string {
  switch (type) {
    case 'task': return `/matters/${parentId}?task=${id}`;
    case 'matter': return `/matters/${id}`;
    case 'contract': return `/contracts/${id}`;
    case 'finding': return `/contracts/${parentId}?finding=${id}`;
    case 'space': return `/spaces/${id}`;
  }
}
