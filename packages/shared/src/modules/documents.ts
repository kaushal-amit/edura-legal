// Phase 6 — Collaborative editor: zod schemas, DTOs and the editor's document model.
// Owned by agent E (see docs/07-phase6-contracts.md).
import { z } from 'zod';
import type { Citation } from '../citations.js';
import type { SharePermission } from '../enums.js';

// ───────────────────────── Constants ─────────────────────────

/** The Y.XmlFragment the editor binds to (Tiptap Collaboration's default `field`). */
export const DOCUMENT_FRAGMENT = 'default';
/** Collaboration tickets are single-purpose and short-lived. */
export const DOCUMENT_TICKET_TTL_SECONDS = 60;
/** At most one `document.updated` domain event per document per window (plus snapshot / restore). */
export const DOCUMENT_EVENT_WINDOW_MS = 60_000;
/** Max .docx import size. */
export const DOCUMENT_IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** Mark names used by suggestion mode (our own implementation, not Tiptap Pro). */
export const SUGGESTION_INSERT_MARK = 'suggestionInsert';
export const SUGGESTION_DELETE_MARK = 'suggestionDelete';
/** Inline citation mark inserted by cited drafting. */
export const CITATION_MARK = 'citation';

export const DOCUMENT_AI_ACTIONS = ['rewrite', 'shorten', 'explain'] as const;
export type DocumentAiAction = (typeof DOCUMENT_AI_ACTIONS)[number];

export type DocumentPermission = 'owner' | 'admin' | SharePermission;

// ───────────────────────── Editor model (ProseMirror / Tiptap JSON) ─────────────────────────

export interface DocMarkJSON { type: string; attrs?: Record<string, unknown> }
export interface DocNodeJSON {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNodeJSON[];
  text?: string;
  marks?: DocMarkJSON[];
}

/** Attributes of a suggestion mark. */
export interface SuggestionAttrs {
  id: string;
  authorId: string | null;
  authorName: string;
  createdAt: string;
}

/** Attributes of a citation mark (the citation's display index plus where it points). */
export interface CitationMarkAttrs {
  index: number;
  label: string;
  quote: string;
  fileId: string | null;
  chunkId: string | null;
  page: number | null;
  url: string | null;
  verification: string | null;
}

// ───────────────────────── Requests ─────────────────────────

const optionalUuid = z.string().uuid().nullable().optional();
/** base64 of an encoded Y.RelativePosition. */
const relPos = z.string().max(2048).regex(/^[A-Za-z0-9+/=_-]*$/);

export const CreateDocumentSchema = z.object({
  title: z.string().trim().min(1).max(300).default('Untitled document'),
  projectId: optionalUuid,
  matterId: optionalUuid,
});
export type CreateDocumentInput = z.infer<typeof CreateDocumentSchema>;

export const UpdateDocumentSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  projectId: optionalUuid,
  matterId: optionalUuid,
});
export type UpdateDocumentInput = z.infer<typeof UpdateDocumentSchema>;

export const DocumentListQuerySchema = z.object({
  q: z.string().max(200).optional(),
  projectId: z.string().uuid().optional(),
  matterId: z.string().uuid().optional(),
});

export const CreateDocumentSnapshotSchema = z.object({
  label: z.string().trim().max(200).default(''),
});

export const CreateDocumentCommentSchema = z.object({
  body: z.string().trim().min(1).max(10_000),
  /** Reply to this thread root. Replies carry no anchor. */
  threadId: z.string().uuid().optional(),
  anchorStart: relPos.optional(),
  anchorEnd: relPos.optional(),
  quote: z.string().max(2000).default(''),
});
export type CreateDocumentCommentInput = z.infer<typeof CreateDocumentCommentSchema>;

export const UpdateDocumentCommentSchema = z.object({
  body: z.string().trim().min(1).max(10_000).optional(),
  resolved: z.boolean().optional(),
});

export const DocumentAiActionSchema = z.object({
  action: z.enum(DOCUMENT_AI_ACTIONS),
  /** The selected text. */
  text: z.string().trim().min(1).max(20_000),
  instructions: z.string().max(2000).optional(),
});
export type DocumentAiActionInput = z.infer<typeof DocumentAiActionSchema>;

export const DocumentDraftSchema = z.object({
  /** What to draft. */
  prompt: z.string().trim().min(1).max(4000),
  /** Vault scope: projects and/or files to draw from (at least one). Defaults to the document's project. */
  projectIds: z.array(z.string().uuid()).max(20).optional(),
  fileIds: z.array(z.string().uuid()).max(200).optional(),
});
export type DocumentDraftInput = z.infer<typeof DocumentDraftSchema>;

// ───────────────────────── DTOs ─────────────────────────

export interface DocumentSummaryDTO {
  id: string;
  title: string;
  ownerId: string;
  ownerName: string;
  projectId: string | null;
  projectName: string | null;
  matterId: string | null;
  matterName: string | null;
  version: number;
  /** First ~240 characters of the text projection. */
  excerpt: string;
  permission: DocumentPermission;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentShareDTO { userId: string; name: string; email: string; permission: SharePermission }

export interface DocumentDetailDTO extends DocumentSummaryDTO {
  contentText: string;
  /** Owner / admin only (others get []). */
  shares: DocumentShareDTO[];
}

export interface DocumentSnapshotDTO {
  id: string;
  label: string;
  createdBy: string | null;
  createdByName: string | null;
  /** Document version when the snapshot was taken. */
  version: number;
  createdAt: string;
}

export interface DocumentSnapshotDetailDTO extends DocumentSnapshotDTO {
  content: DocNodeJSON;
  text: string;
}

export interface DocumentCommentDTO {
  id: string;
  documentId: string;
  threadId: string | null;
  authorId: string | null;
  authorName: string;
  body: string;
  anchorStart: string | null;
  anchorEnd: string | null;
  quote: string;
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentTicketDTO {
  /** Pass as the Hocuspocus `token`. */
  ticket: string;
  /** WebSocket URL of the collaboration server. */
  url: string;
  /** The Hocuspocus document name. */
  name: string;
  permission: DocumentPermission;
  readOnly: boolean;
  expiresAt: string;
  user: { id: string; name: string; color: string };
}

export interface DocumentAiResultDTO {
  action: DocumentAiAction;
  /** Replacement text (rewrite / shorten) or the explanation (explain). */
  text: string;
}

export interface DocumentDraftDTO {
  /** Block nodes to insert (citations carried as `citation` marks). */
  content: DocNodeJSON[];
  markdown: string;
  citations: Citation[];
}

// ───────────────────────── Collaboration ticket ─────────────────────────

/** Payload of an HMAC-signed collaboration ticket (`base64url(json).base64url(hmac)`). */
export interface DocumentTicketPayload {
  /** Document id (= Hocuspocus document name). */
  d: string;
  /** User id. */
  u: string;
  /** Workspace id. */
  w: string;
  /** Session id hash the ticket was minted under. */
  s: string;
  /** Permission at mint time (re-checked on connect). */
  p: DocumentPermission;
  /** Expiry, epoch seconds. */
  exp: number;
  /** Nonce. */
  n: string;
}

/** Deterministic per-user cursor colour. */
export function documentUserColor(userId: string): string {
  const palette = ['#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed', '#dc2626', '#0891b2', '#65a30d', '#c026d3', '#ea580c'];
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) >>> 0;
  return palette[h % palette.length]!;
}
