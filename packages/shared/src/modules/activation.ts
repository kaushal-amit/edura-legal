// Phase 13 — A1: guided activation. A first-run setup checklist whose steps complete themselves from real events
// (audit events and existing data), starter packs of clearly labelled sample content, workflow pins, and durable
// Academy progress. Funnel analytics read the completion timestamps and the `activation.*` audit events.
import { z } from 'zod';

/** Which kind of team the workspace checklist and starter pack are tuned for. */
export const ACTIVATION_PROFILES = ['in_house', 'law_firm'] as const;
export type ActivationProfile = (typeof ACTIVATION_PROFILES)[number];

/** Every checklist step. Which ones a checklist shows depends on its scope (workspace or member) and profile. */
export const ACTIVATION_STEP_IDS = [
  'invite_colleague', 'upload_documents', 'ask_cited_question', 'playbook_review', 'intake_portal',
  'build_chronology', 'create_matter', 'connect_word', 'secure_sign_in',
] as const;
export type ActivationStepId = (typeof ACTIVATION_STEP_IDS)[number];

/** `workspace`: the owner/admin checklist (shared by all admins). `member`: a member's own short checklist. */
export type ActivationScope = 'workspace' | 'member';

export interface ActivationStepDefinition {
  id: ActivationStepId;
  /** Optional steps are shown but do not count towards completion. */
  optional: boolean;
  /** Profiles the step appears in (workspace scope). */
  profiles: ActivationProfile[];
  /** Shown in the member checklist too (evaluated for that person only). */
  member: boolean;
  /** Where "Do it" goes (the web may replace it with a richer action, e.g. asking about the sample project). */
  href: string;
  /** Academy lesson id (`/academy#<lesson>`) that explains the feature, if any. */
  lesson: string | null;
}

export const ACTIVATION_STEPS: readonly ActivationStepDefinition[] = [
  { id: 'upload_documents', optional: false, profiles: ['in_house', 'law_firm'], member: false, href: '/vault', lesson: 'vault' },
  { id: 'ask_cited_question', optional: false, profiles: ['in_house', 'law_firm'], member: true, href: '/', lesson: 'assist' },
  { id: 'playbook_review', optional: false, profiles: ['in_house', 'law_firm'], member: false, href: '/contracts', lesson: 'contracts' },
  { id: 'intake_portal', optional: false, profiles: ['in_house'], member: false, href: '/settings?tab=intake', lesson: null },
  { id: 'build_chronology', optional: false, profiles: ['law_firm'], member: false, href: '/chronologies', lesson: 'litigation' },
  { id: 'create_matter', optional: false, profiles: ['in_house', 'law_firm'], member: false, href: '/matters', lesson: 'workflows' },
  { id: 'invite_colleague', optional: false, profiles: ['in_house', 'law_firm'], member: false, href: '/settings?tab=members', lesson: 'platform' },
  { id: 'connect_word', optional: false, profiles: ['in_house', 'law_firm'], member: true, href: '/settings?tab=addins', lesson: 'office' },
  { id: 'secure_sign_in', optional: true, profiles: ['in_house', 'law_firm'], member: false, href: '/settings?tab=security', lesson: 'platform' },
];

/** Steps of one checklist, in display order. */
export function activationStepsFor(scope: ActivationScope, profile: ActivationProfile): ActivationStepDefinition[] {
  return ACTIVATION_STEPS.filter((s) => (scope === 'member' ? s.member : s.profiles.includes(profile)));
}

export interface ActivationStepDTO {
  id: ActivationStepId;
  optional: boolean;
  done: boolean;
  /** When the evidence happened (the first matching event), not when it was noticed. */
  completedAt: string | null;
  href: string;
  lesson: string | null;
}

export const STARTER_PACKS = ['in_house', 'law_firm'] as const;
export type StarterPackId = (typeof STARTER_PACKS)[number];

/** Kinds of sample resources a starter pack creates (each row is tagged `sample` and removed together). */
export const SAMPLE_RESOURCE_TYPES = [
  'project', 'file', 'playbook', 'contract', 'intake_type', 'intake_portal', 'workflow_pin', 'matter', 'chronology',
] as const;
export type SampleResourceType = (typeof SAMPLE_RESOURCE_TYPES)[number];

export interface StarterPackStateDTO {
  id: StarterPackId;
  loaded: boolean;
  loadedAt: string | null;
  /** Sample resources currently in the workspace, by kind. */
  counts: Partial<Record<SampleResourceType, number>>;
}

/** Ids of the main sample resources, so the checklist can deep-link into them. */
export interface SampleLinksDTO {
  projectId: string | null;
  /** Ingestion state of the sample documents: a cited question works once they are ready. */
  filesReady: number;
  filesTotal: number;
  contractId: string | null;
  matterId: string | null;
  chronologyId: string | null;
}

export interface ActivationStateDTO {
  scope: ActivationScope;
  profile: ActivationProfile;
  /** The first-run answer (workspace checklist); null until an owner or admin answers. */
  orgType: ActivationOrgType | null;
  steps: ActivationStepDTO[];
  /** Required steps done / required steps. */
  done: number;
  total: number;
  completedAt: string | null;
  dismissedAt: string | null;
  /** Shown while not complete and not dismissed. */
  visible: boolean;
  /** Owners and admins load and remove starter packs. */
  canManagePacks: boolean;
  packs: StarterPackStateDTO[];
  /** Any sample content in the workspace (drives "Remove sample content"). */
  hasSamples: boolean;
  samples: SampleLinksDTO;
}

export const ActivationDismissSchema = z.object({ dismissed: z.boolean() });
export const ActivationProfileSchema = z.object({ profile: z.enum(ACTIVATION_PROFILES) });

export interface StarterPackResultDTO {
  pack: StarterPackId;
  /** false when the pack was already loaded (nothing was created a second time). */
  created: boolean;
  counts: Partial<Record<SampleResourceType, number>>;
  state: ActivationStateDTO;
}

export interface SampleRemovalResultDTO {
  removed: Partial<Record<SampleResourceType, number>>;
  state: ActivationStateDTO;
}

// ───────────────────────── Workflow pins ─────────────────────────

export interface WorkflowPinDTO {
  workflowId: string;
  pinnedAt: string;
  /** Pinned by a starter pack (removed with the sample content). */
  sample: boolean;
}

// ───────────────────────── Academy progress ─────────────────────────

/** Academy lesson ids: lowercase slugs. */
export const ACADEMY_LESSON_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const ACADEMY_MAX_LESSONS = 200;
export const AcademyProgressPutSchema = z.object({ done: z.boolean() });
export interface AcademyProgressDTO { completed: Record<string, string> }

// ───────────────────────── First-run question ─────────────────────────

/** "What kind of team is this workspace for?" — picks the checklist variant and the starter pack offered first. */
export const ACTIVATION_ORG_TYPES = ['in_house', 'law_firm', 'other'] as const;
export type ActivationOrgType = (typeof ACTIVATION_ORG_TYPES)[number];
export const ActivationOrgTypeSchema = z.object({ orgType: z.enum(ACTIVATION_ORG_TYPES) });
/** The checklist profile an answer selects ("other" uses the in-house steps and offers both packs). */
export const profileForOrgType = (o: ActivationOrgType): ActivationProfile => (o === 'law_firm' ? 'law_firm' : 'in_house');

// ───────────────────────── Navigation mode ─────────────────────────

/** essentials: the core destinations only (default for people in their first two weeks); full: everything. */
export const NAV_MODES = ['essentials', 'full'] as const;
export type NavMode = (typeof NAV_MODES)[number];
export const UiPreferencesSchema = z.object({ navMode: z.enum(NAV_MODES) });
export interface UiPreferencesDTO {
  navMode: NavMode;
  /** false while the person has not chosen (navMode is then the default for their account age). */
  chosen: boolean;
}

// ───────────────────────── Invite links ─────────────────────────

/** Roles an invite link can grant (owners are never created by link; guests join through Spaces). */
export const INVITE_LINK_ROLES = ['admin', 'member', 'viewer'] as const;
export type InviteLinkRole = (typeof INVITE_LINK_ROLES)[number];
export const CreateInviteLinkSchema = z.object({
  role: z.enum(INVITE_LINK_ROLES).default('member'),
  /** 1 to 30 days. */
  expiresInDays: z.number().int().min(1).max(30).default(7),
  singleUse: z.boolean().default(true),
});
export const InviteLinkTokenSchema = z.object({ token: z.string().min(20).max(200) });

export interface InviteLinkDTO {
  id: string;
  role: InviteLinkRole;
  singleUse: boolean;
  useCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  createdByName: string | null;
  /** active, used (single-use link already used), expired or revoked. */
  state: 'active' | 'used' | 'expired' | 'revoked';
}
/** Returned once, when the link is created: the only time the token is visible. */
export interface CreatedInviteLinkDTO { link: InviteLinkDTO; url: string; token: string }
/** What the signup page shows for an invite link (public). */
export interface InviteLinkPreviewDTO { valid: boolean; workspaceName: string | null; role: InviteLinkRole | null }
/** POST /invite-links/accept for a signed-in person. */
export interface InviteLinkAcceptDTO {
  joined: boolean;
  /** The email address must be verified first: the join happens when the emailed link is opened. */
  verificationRequired: boolean;
  /** Joined, but the workspace needs SSO or a second factor: sign in again to open it. */
  signInRequired: boolean;
  workspaceId: string | null;
  workspaceName: string | null;
}
/** Signup answer when the person was invited: no workspace of their own is created and no session starts yet. */
export interface SignupPendingInviteDTO { joinPending: true; emailVerified: false; devVerificationToken?: string }
