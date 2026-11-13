// Phase 2 — owned by the Spaces agent. Zod request schemas + response DTOs for Spaces, Groups and Ethical walls.
import { z } from 'zod';
import { SHARE_PERMISSIONS, type SharePermission } from '../enums.js';

// ───────────────────────── Spaces ─────────────────────────

// Phase 8 — P: documents, custom agents, playbooks and workflows are space resources too.
export const SPACE_RESOURCE_TYPES = ['project', 'thread', 'grid', 'matter', 'contract', 'document', 'custom_agent', 'playbook', 'workflow'] as const;
export type SpaceResourceType = (typeof SPACE_RESOURCE_TYPES)[number];

/** Phase 8 — P: space_admin manages the space (members, approvals, analytics) like a host, but is not its organiser. */
export const SPACE_MEMBER_ROLES = ['host', 'space_admin', 'member', 'guest'] as const;
export type SpaceMemberRole = (typeof SPACE_MEMBER_ROLES)[number];

export const SPACE_RESOURCE_STATUSES = ['pending', 'approved', 'rejected', 'revoked'] as const;
export type SpaceResourceStatus = (typeof SPACE_RESOURCE_STATUSES)[number];

export const CreateSpaceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4000).optional(),
  counterpartyName: z.string().max(200).optional(),
  /** Two-sided approval: a guest must also approve shared resources (default true). */
  requireGuestApproval: z.boolean().optional(),
});
export type CreateSpaceInput = z.infer<typeof CreateSpaceSchema>;

export const UpdateSpaceSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  counterpartyName: z.string().max(200).optional(),
  requireGuestApproval: z.boolean().optional(),
  status: z.enum(['active', 'archived']).optional(),
});
export type UpdateSpaceInput = z.infer<typeof UpdateSpaceSchema>;

/** Internal users are added by email (host or member). role 'guest' invites an external collaborator. */
export const AddSpaceMemberSchema = z.object({
  email: z.string().trim().email().max(320),
  role: z.enum(SPACE_MEMBER_ROLES).default('member'),
});
export type AddSpaceMemberInput = z.infer<typeof AddSpaceMemberSchema>;

export const ShareSpaceResourceSchema = z.object({
  resourceType: z.enum(SPACE_RESOURCE_TYPES),
  resourceId: z.string().uuid(),
  permission: z.enum(SHARE_PERMISSIONS).default('view'),
  note: z.string().max(1000).optional(),
});
export type ShareSpaceResourceInput = z.infer<typeof ShareSpaceResourceSchema>;

export const SpaceDecisionSchema = z.object({ note: z.string().max(1000).optional() });

export interface SpaceUserRefDTO { id: string; name: string; email: string }

export interface SpaceDTO {
  id: string;
  name: string;
  description: string;
  counterpartyName: string;
  status: 'active' | 'archived';
  ownerId: string;
  requireGuestApproval: boolean;
  /** The caller's role in the space; null for workspace admins who are not members. */
  myRole: SpaceMemberRole | null;
  /** True when the caller may manage members, approve as host and revoke. */
  canManage: boolean;
  memberCount: number;
  guestCount: number;
  resourceCount: number;
  pendingCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SpaceMemberDTO { userId: string; name: string; email: string; role: SpaceMemberRole; addedAt: string }
export interface SpacePendingGuestDTO { email: string; invitedAt: string; invitedBy: string | null }

export interface SpaceResourceDTO {
  id: string;
  resourceType: SpaceResourceType;
  resourceId: string;
  /** Display title. "Restricted resource" when the caller is screened out by an ethical wall. */
  title: string;
  permission: SharePermission;
  status: SpaceResourceStatus;
  requestedBy: SpaceUserRefDTO | null;
  hostApprovedBy: SpaceUserRefDTO | null;
  guestApprovedBy: SpaceUserRefDTO | null;
  /** Whether a guest approval is required for this resource to become visible. */
  needsGuestApproval: boolean;
  /** In-app link (null when the caller cannot open it). */
  link: string | null;
  /** The side on which the caller can approve right now, if any. */
  canApproveAs: 'host' | 'guest' | null;
  canReject: boolean;
  canRevoke: boolean;
  note: string;
  /** Phase 14 — F1: shared before the guest joined; waiting for the guest side to confirm it. */
  reconfirm?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SpaceDetailDTO extends SpaceDTO {
  members: SpaceMemberDTO[];
  pendingGuests: SpacePendingGuestDTO[];
  resources: SpaceResourceDTO[];
}

export interface SpaceActivityDTO {
  id: string;
  action: string;
  user: SpaceUserRefDTO | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

// ───────────────────────── Groups ─────────────────────────

export const CreateGroupSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  userIds: z.array(z.string().uuid()).max(5000).optional(),
});
export type CreateGroupInput = z.infer<typeof CreateGroupSchema>;

export const UpdateGroupSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
});
export type UpdateGroupInput = z.infer<typeof UpdateGroupSchema>;

export const SetGroupMembersSchema = z.object({ userIds: z.array(z.string().uuid()).max(5000) });

export interface GroupDTO {
  id: string;
  name: string;
  description: string;
  externalId: string | null;
  /** Provisioned by SCIM: name and members are managed by the identity provider. */
  readOnly: boolean;
  members: SpaceUserRefDTO[];
  createdAt: string;
}

// ───────────────────────── Ethical walls ─────────────────────────

export const WALL_RESOURCE_TYPES = ['project', 'thread', 'grid', 'matter', 'contract', 'space'] as const;
export type WallResourceType = (typeof WALL_RESOURCE_TYPES)[number];
export const WALL_PRINCIPAL_TYPES = ['user', 'group'] as const;
export type WallPrincipalType = (typeof WALL_PRINCIPAL_TYPES)[number];

const WallResourceRef = z.object({ resourceType: z.enum(WALL_RESOURCE_TYPES), resourceId: z.string().uuid() });
const WallPrincipalRef = z.object({ principalType: z.enum(WALL_PRINCIPAL_TYPES), principalId: z.string().uuid() });

export const CreateWallSchema = z.object({
  name: z.string().trim().min(1).max(200),
  reason: z.string().max(4000).optional(),
  active: z.boolean().optional(),
  resources: z.array(WallResourceRef).max(1000).default([]),
  principals: z.array(WallPrincipalRef).max(1000).default([]),
});
export type CreateWallInput = z.infer<typeof CreateWallSchema>;

export const UpdateWallSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  reason: z.string().max(4000).optional(),
  active: z.boolean().optional(),
  resources: z.array(WallResourceRef).max(1000).optional(),
  principals: z.array(WallPrincipalRef).max(1000).optional(),
});
export type UpdateWallInput = z.infer<typeof UpdateWallSchema>;

export interface WallResourceDTO { resourceType: WallResourceType; resourceId: string; title: string }
export interface WallPrincipalDTO { principalType: WallPrincipalType; principalId: string; name: string; detail: string }

export interface WallDTO {
  id: string;
  name: string;
  reason: string;
  active: boolean;
  createdBy: SpaceUserRefDTO | null;
  resources: WallResourceDTO[];
  principals: WallPrincipalDTO[];
  createdAt: string;
}

/** Result row of GET /walls/resources (admin picker across all workspace resources). */
export interface WallResourceOptionDTO { resourceType: WallResourceType; resourceId: string; title: string; ownerName: string }
