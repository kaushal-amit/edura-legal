// Phase 14 — F1: product quick wins from the persona walkthroughs (redline export safeguard,
// background-safe Assist turns, two-way Space approval and the guest home).
import type { SpaceResourceType } from './spaces.js';

// ───────────────────────── Redline export safeguard ─────────────────────────

/** 409 `details.code` when an export would contain no tracked changes and the caller did not confirm. */
export const REDLINE_EMPTY_CODE = 'redline_empty';

/** Which suggested redlines go into the export: only the accepted ones, or every open suggestion as well. */
export const REDLINE_INCLUDE = ['accepted', 'suggested'] as const;
export type RedlineInclude = (typeof REDLINE_INCLUDE)[number];

export type RedlineUnplacedReasonDTO = 'not_found' | 'overlap' | 'crosses_structure';

export interface RedlinePreviewDTO {
  include: RedlineInclude;
  /** Findings of the current version with a status of accepted (and a redline to place). */
  acceptedCount: number;
  /** Findings still open (not accepted or rejected) that carry a suggested redline. */
  suggestedCount: number;
  /** Findings whose suggestions were rejected. */
  rejectedCount: number;
  /** Tracked changes the export will contain with this `include`. */
  trackedChanges: number;
  /** Per finding: edits that could not be placed in the document. */
  unplaced: Array<{ findingId: string | null; ruleTitle: string; reason: RedlineUnplacedReasonDTO }>;
  /** The original is not Word: the export needs `convert=docx` (see REDLINE_NEEDS_DOCX_CODE). */
  needsConversion: boolean;
  originalFormat: string | null;
}

export interface RedlineEmptyDetails {
  code: typeof REDLINE_EMPTY_CODE;
  acceptedCount: number;
  suggestedCount: number;
  unplaced: RedlinePreviewDTO['unplaced'];
}

// ───────────────────────── Background-safe Assist turns ─────────────────────────

/** A turn still generating on the server (the browser may have closed). */
export interface ActiveAssistTurnDTO { messageId: string; userMessageId: string; startedAt: string }

// ───────────────────────── Guest home ─────────────────────────

export interface GuestHomeItemDTO {
  spaceId: string;
  spaceName: string;
  spaceResourceId: string;
  resourceType: SpaceResourceType;
  title: string;
  link: string | null;
  requestedBy: string | null;
  /** Shared before the guest joined: the guest is asked to confirm it. */
  reconfirm: boolean;
  createdAt: string;
}

export interface GuestHomeActivityDTO {
  id: string; spaceId: string; spaceName: string; action: string; who: string | null;
  metadata: Record<string, unknown>; createdAt: string;
}

export interface GuestHomeDTO {
  firm: string;
  spaces: Array<{ id: string; name: string; counterpartyName: string; description: string; hosts: string[] }>;
  /** Items waiting for the caller's side to approve (guest side for guests, host side for hosts). */
  awaiting: GuestHomeItemDTO[];
  /** Items both sides approved, that the caller can open. */
  shared: GuestHomeItemDTO[];
  activity: GuestHomeActivityDTO[];
}
