// Phase 14 — M: the matter as hub (link existing work, overview, timeline), one Drafts list, client-email mode.
import { z } from 'zod';
import type { Citation } from '../citations.js';

// ───────────────────────── Matter links ─────────────────────────

/** What can be linked to a matter. A link is a pointer only: it never grants access to the item. */
export const MATTER_LINK_TYPES = ['contract', 'thread', 'draft', 'document', 'grid', 'chronology', 'research', 'project'] as const;
export type MatterLinkType = (typeof MATTER_LINK_TYPES)[number];

/** 'manual': linked with a picker; 'auto': created from inside the matter; 'native': the item's own matter field (or the matter's project). */
export type MatterLinkSource = 'manual' | 'auto' | 'native';

/** Request header the web app sends when it creates work from inside a matter; the API links the new item. */
export const MATTER_CONTEXT_HEADER = 'x-edura-matter-id';
/** Response header set when the API linked a newly created item to the matter in MATTER_CONTEXT_HEADER. */
export const MATTER_LINKED_HEADER = 'x-edura-matter-linked';

export const CreateMatterLinkSchema = z.object({
  type: z.enum(MATTER_LINK_TYPES),
  id: z.string().uuid(),
});

export const MatterLinkCandidatesQuerySchema = z.object({
  type: z.enum(MATTER_LINK_TYPES),
  q: z.string().max(200).optional(),
});

export const MatterPickerQuerySchema = z.object({
  q: z.string().max(200).optional(),
});

export interface MatterLinkedItemDTO {
  type: MatterLinkType;
  id: string;
  title: string;
  /** Short context line (counterparty, project, status…). */
  subtitle: string;
  /** Web route that opens the item. */
  href: string;
  updatedAt: string | null;
  source: MatterLinkSource;
  linkedAt: string | null;
  linkedBy: string | null;
  /** The caller may remove this link (matter edit; for a native link also edit on the item). */
  canUnlink: boolean;
}

export type MatterLinkCountsDTO = Record<MatterLinkType, number>;

export interface MatterLinksDTO {
  items: MatterLinkedItemDTO[];
  counts: MatterLinkCountsDTO;
  canLink: boolean;
}

export interface MatterLinkCandidateDTO {
  type: MatterLinkType;
  id: string;
  title: string;
  subtitle: string;
  updatedAt: string | null;
  /** Already linked to this matter. */
  linked: boolean;
}

/** A matter an item is linked to (item-side "Add to matter"). */
export interface ItemMatterLinkDTO {
  matterId: string;
  name: string;
  clientName: string;
  matterNumber: string | null;
  source: MatterLinkSource;
  canUnlink: boolean;
}

/** Matters the caller can link items to (edit access), for the item-side picker. */
export interface MatterPickOptionDTO {
  id: string; name: string; clientName: string; matterNumber: string | null; status: string;
}

export interface MatterKeyDateDTO {
  id: string;
  kind: 'obligation' | 'task';
  /** ISO date (YYYY-MM-DD) or timestamp. */
  date: string;
  title: string;
  /** Contract title (obligations) or phase title (tasks). */
  context: string;
  party: string;
  status: string;
  overdue: boolean;
  href: string;
}

export interface MatterOpenTaskDTO {
  id: string; title: string; status: string; dueDate: string | null; overdue: boolean; assigneeName: string | null;
}

export interface MatterTimelineEventDTO {
  id: string;
  action: string;
  at: string;
  actor: string | null;
  type: MatterLinkType | 'matter';
  resourceId: string;
  title: string;
  href: string | null;
}

export interface MatterOverviewDTO {
  counts: MatterLinkCountsDTO;
  items: MatterLinkedItemDTO[];
  keyDates: MatterKeyDateDTO[];
  openTasks: MatterOpenTaskDTO[];
  timeline: MatterTimelineEventDTO[];
  canLink: boolean;
}

// ───────────────────────── One Drafts list ─────────────────────────

/** Where a draft comes from: a named Assist draft, an answer's draft document, an agent's output, an editor document, a research memo. */
export const DRAFT_KINDS = ['assist_draft', 'answer_draft', 'agent_output', 'document', 'research_memo'] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

export const DraftsListQuerySchema = z.object({
  kind: z.enum(DRAFT_KINDS).optional(),
  q: z.string().max(200).optional(),
  matterId: z.string().uuid().optional(),
  mine: z.enum(['0', '1']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export interface UnifiedDraftDTO {
  kind: DraftKind;
  id: string;
  title: string;
  /** Email or document layout (Assist drafts); null for others. */
  layout: 'document' | 'email' | null;
  /** What produced it (thread title, agent task, research question…). */
  sourceLabel: string;
  sourceHref: string | null;
  /** Opens the draft itself. */
  href: string;
  owner: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  canDelete: boolean;
  /** Word export endpoint (API path, without /api) that keeps the feature's own formatting. */
  wordPath: string;
  /** Thread id for answer drafts and Assist drafts (exports and client email use it). */
  threadId: string | null;
  /** Answer drafts: the message id. */
  messageId: string | null;
}

export interface UnifiedDraftsDTO {
  items: UnifiedDraftDTO[];
  counts: Record<DraftKind, number>;
}

/** Text of any draft or answer, for Markdown / plain-text export, copy and the email draft. */
export interface DraftContentDTO {
  title: string;
  markdown: string;
  citations: Citation[];
}

// ───────────────────────── Client-email mode ─────────────────────────

export const CLIENT_EMAIL_SOURCE_KINDS = ['message', 'thread_draft', 'agent_run', 'document', 'research', 'finding', 'content'] as const;
export type ClientEmailSourceKind = (typeof CLIENT_EMAIL_SOURCE_KINDS)[number];
/** 'created': generated only; 'pending': waiting in the Outlook add-in; 'delivered': inserted into an Outlook draft. */
export type ClientEmailDeliveryStatus = 'created' | 'pending' | 'delivered' | 'dismissed';

export const ContentRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), threadId: z.string().uuid(), messageId: z.string().uuid(), part: z.enum(['answer', 'draft']).default('answer') }),
  z.object({ kind: z.literal('thread_draft'), draftId: z.string().uuid() }),
  z.object({ kind: z.literal('agent_run'), runId: z.string().uuid() }),
  z.object({ kind: z.literal('document'), documentId: z.string().uuid() }),
  z.object({ kind: z.literal('research'), runId: z.string().uuid() }),
  z.object({ kind: z.literal('finding'), contractId: z.string().uuid(), findingId: z.string().uuid() }),
  z.object({ kind: z.literal('content'), title: z.string().max(300).default(''), markdown: z.string().min(1).max(100_000) }),
]);
export type ContentRef = z.infer<typeof ContentRefSchema>;

export const ClientEmailRequestSchema = z.object({
  source: ContentRefSchema,
  /** Matter whose client name fills the greeting (must be visible to the caller). */
  matterId: z.string().uuid().nullable().optional(),
  recipientName: z.string().max(200).optional(),
  to: z.string().max(500).optional(),
  /** Overrides the saved sign-off for this email only. */
  signOff: z.string().max(1000).optional(),
  /** Also queue the email for the paired Outlook add-in. */
  sendToOutlook: z.boolean().default(false),
});

export interface ClientEmailReferenceDTO { label: string }

export interface ClientEmailDTO {
  id: string;
  subject: string;
  /** Plain text, ready to paste: greeting, body, sign-off. */
  body: string;
  to: string;
  references: ClientEmailReferenceDTO[];
  signOff: string;
  outlookPaired: boolean;
  queuedForOutlook: boolean;
}

export const QueueClientEmailSchema = z.object({
  subject: z.string().max(500),
  body: z.string().min(1).max(100_000),
  to: z.string().max(500).default(''),
});

export const UpdateEmailProfileSchema = z.object({ signOff: z.string().max(1000) });

export interface EmailProfileDTO {
  signOff: string;
  /** Used when signOff is empty ("Kind regards,\n<name>"). */
  defaultSignOff: string;
  outlookPaired: boolean;
}

/** A client email waiting for the Outlook add-in. */
export interface OutlookClientDraftDTO {
  id: string; subject: string; body: string; to: string; createdAt: string; status: ClientEmailDeliveryStatus;
}
