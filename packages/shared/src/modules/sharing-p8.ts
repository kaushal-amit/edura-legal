// Phase 8 — P (sharing and spaces): principal-based sharing (user / group / whole workspace) and space extras.
import { z } from 'zod';
import { SHARE_PERMISSIONS, type SharePermission } from '../enums.js';
import { CUSTOM_AGENT_SHARE_LEVELS, type CustomAgentShareLevel } from './agent-builder.js';
import type { SpaceUserRefDTO } from './spaces.js';

// ───────────────────────── Sharing ─────────────────────────

/** Every resource with a share dialog. All of them can be shared with a user, a group or the whole workspace. */
export const SHAREABLE_RESOURCE_TYPES = [
  'thread', 'project', 'grid', 'workflow', 'matter', 'contract', 'chronology', 'document', 'custom_agent', 'playbook',
] as const;
export type ShareableResourceType = (typeof SHAREABLE_RESOURCE_TYPES)[number];
export const isShareableResourceType = (t: string): t is ShareableResourceType => (SHAREABLE_RESOURCE_TYPES as readonly string[]).includes(t);

export const SHARE_PRINCIPAL_KINDS = ['user', 'group', 'workspace'] as const;
export type SharePrincipalKind = (typeof SHARE_PRINCIPAL_KINDS)[number];

/**
 * Grant (or change) access. `user`: give `email` or `principalId`; `group`: `principalId`; `workspace`: nothing else
 * (everyone in the workspace except guests). Custom agents take a `level` instead of a `permission`.
 */
export const GrantShareSchema = z.object({
  principalType: z.enum(SHARE_PRINCIPAL_KINDS),
  principalId: z.string().uuid().optional(),
  email: z.string().trim().email().max(320).optional(),
  permission: z.enum(SHARE_PERMISSIONS).optional(),
  level: z.enum(CUSTOM_AGENT_SHARE_LEVELS).optional(),
}).refine((v) => v.principalType !== 'group' || !!v.principalId, { message: 'principalId is required for a group', path: ['principalId'] })
  .refine((v) => v.principalType !== 'user' || !!v.principalId || !!v.email, { message: 'email or principalId is required for a user', path: ['email'] });
export type GrantShareInput = z.infer<typeof GrantShareSchema>;

export interface ShareEntryDTO {
  principalType: SharePrincipalKind;
  /** User id, group id, or the workspace id. */
  principalId: string;
  name: string;
  /** Email for a user, "N members" for a group, "Everyone except guests" for the workspace. */
  detail: string;
  permission: SharePermission;
  /** Custom agents only. */
  level: CustomAgentShareLevel | null;
  createdAt: string | null;
}

export interface ShareListDTO {
  resourceType: ShareableResourceType;
  resourceId: string;
  /** False when sharing is turned off for the workspace. */
  sharingEnabled: boolean;
  /** Which access choices this resource offers ("view"/"edit", or the custom-agent levels). */
  choices: string[];
  entries: ShareEntryDTO[];
}

export interface SharePrincipalOptionDTO {
  principalType: Exclude<SharePrincipalKind, 'workspace'>;
  principalId: string;
  name: string;
  detail: string;
}

/** The access choices offered for a resource type. */
export function shareChoices(type: ShareableResourceType): string[] {
  return type === 'custom_agent' ? [...CUSTOM_AGENT_SHARE_LEVELS] : [...SHARE_PERMISSIONS];
}

// ───────────────────────── Spaces: SCIM guest groups ─────────────────────────

export const LinkSpaceGuestGroupSchema = z.object({
  groupId: z.string().uuid(),
  /** The one external organisation this group provisions, e.g. "acme.com". */
  externalDomain: z.string().trim().toLowerCase().min(3).max(253).regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Enter a domain such as acme.com'),
});
export type LinkSpaceGuestGroupInput = z.infer<typeof LinkSpaceGuestGroupSchema>;

export interface SpaceGuestGroupDTO {
  id: string;
  groupId: string;
  groupName: string;
  /** Provisioned by SCIM (the identity provider manages its members). */
  scim: boolean;
  externalDomain: string;
  /** Guests this link added to the space. */
  provisionedCount: number;
  /** Group members not provisioned, with the reason (other domain, internal role). */
  skipped: Array<{ email: string; reason: string }>;
  lastSyncedAt: string | null;
  createdAt: string;
}

// ───────────────────────── Spaces: analytics ─────────────────────────

export interface SpaceAnalyticsDTO {
  days: number;
  totals: { events: number; activeUsers: number; guestsActive: number; runs: number; resources: number };
  /** One entry per day (oldest first), including days with no activity. */
  activity: Array<{ date: string; events: number; users: number }>;
  activeUsers: Array<{ user: SpaceUserRefDTO; role: string; events: number; lastActiveAt: string }>;
  topActions: Array<{ action: string; count: number }>;
  runs: {
    total: number;
    byStatus: Record<string, number>;
    recent: Array<{ id: string; task: string; status: string; user: SpaceUserRefDTO | null; createdAt: string }>;
  };
}
