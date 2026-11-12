// Phase 7 — agent G: feature controls, branding, notice, notifications hub, space templates,
// view-as-guest preview, per-organisation access levels, agents export.
import { z } from 'zod';
import { SHARE_PERMISSIONS, type SharePermission } from '../enums.js';

// ───────────────────────── G1 Feature controls ─────────────────────────

/** Opt-in features an admin can switch on or off, workspace-wide or for chosen groups. */
export const FEATURE_KEYS = [
  'writing_styles', 'translate', 'table_actions', 'file_generation', 'outlook_agents', 'memory',
  'documents', 'public_api', 'model_picker', 'web_search', 'playbook_builder', 'organisation_context',
  'dictation', // Phase 8 — S
  'office_editing', // Phase 8 — F
  'dms_agent', 'vault_organise', 'assist_suggestions', // Phase 8 — G
  'mcp_server', 'watch_gap_analysis', 'agent_schedules', 'agent_simulation', // Phase 11 — B3/B5 (preview features)
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

/** Phase 11 — B3: release stage. Preview features need the workspace's preview terms accepted before they can be enabled. */
export const FEATURE_STAGES = ['ga', 'preview'] as const;
export type FeatureStage = (typeof FEATURE_STAGES)[number];

export interface FeatureDefinition {
  key: FeatureKey;
  /** Phase 11 — B3: omitted = 'ga'. */
  stage?: FeatureStage;
  /** Value used until an admin saves a setting for the feature. */
  defaultEnabled: boolean;
  label: string;
  description: string;
}

/** Defaults keep every existing surface on; flip `defaultEnabled` to ship a feature "off until requested". */
export const FEATURE_DEFINITIONS: Record<FeatureKey, FeatureDefinition> = {
  writing_styles: { key: 'writing_styles', defaultEnabled: true, label: 'Writing styles', description: 'Saved personal and shared styles applied to drafting.' },
  translate: { key: 'translate', defaultEnabled: true, label: 'Translate', description: 'Translate pasted text or uploaded files with review notes.' },
  table_actions: { key: 'table_actions', defaultEnabled: true, label: 'Table actions', description: 'Ask in plain language to change a review grid.' },
  file_generation: { key: 'file_generation', defaultEnabled: true, label: 'File generation', description: 'Create spreadsheets, slide outlines and PDFs from answers.' },
  outlook_agents: { key: 'outlook_agents', defaultEnabled: true, label: 'Outlook agents', description: 'Filing, reply drafting and inbox triage from Outlook.' },
  memory: { key: 'memory', defaultEnabled: true, label: 'Memory', description: 'Remember lasting preferences and show where they were applied.' },
  documents: { key: 'documents', defaultEnabled: true, label: 'Documents', description: 'Collaborative documents with comments and AI edits.' },
  public_api: { key: 'public_api', defaultEnabled: true, label: 'Public API', description: 'API keys and webhooks for programmatic access.' },
  model_picker: { key: 'model_picker', defaultEnabled: true, label: 'Model picker', description: 'Choose a specific model within the allowed tiers.' },
  web_search: { key: 'web_search', defaultEnabled: true, label: 'Web search', description: 'Allow the open web as a source.' },
  playbook_builder: { key: 'playbook_builder', defaultEnabled: true, label: 'Playbook builder', description: 'Draft playbook rules by conversation.' },
  organisation_context: { key: 'organisation_context', defaultEnabled: true, label: 'Organisation context', description: 'Apply the organisation priorities, positions and risk appetite (set in Settings) to Assist, playbook review and contract review.' },
  dictation: { key: 'dictation', defaultEnabled: true, label: 'Dictation', description: 'Voice input in the prompt box. The browser’s speech service processes the audio.' }, // Phase 8 — S
  office_editing: { key: 'office_editing', defaultEnabled: true, label: 'Office editing', description: 'Edit Vault Word, Excel and PowerPoint files in place as new versions, with formatting kept.' }, // Phase 8 — F
  dms_agent: { key: 'dms_agent', defaultEnabled: true, label: 'Agentic DMS search', description: 'Assist plans searches of your connected Drive or SharePoint, narrows them and imports the files you approve.' }, // Phase 8 — G
  vault_organise: { key: 'vault_organise', defaultEnabled: true, label: 'Organise Vault', description: 'An agent proposes folder moves and renames for a Vault project; nothing changes until you confirm.' }, // Phase 8 — G
  assist_suggestions: { key: 'assist_suggestions', defaultEnabled: true, label: 'Assist suggestions', description: 'Suggest sources, Vault projects, review tables, workflows and agents while you type.' }, // Phase 8 — G
  // Phase 11 — B3: preview features. Off until an admin accepts the preview terms and switches them on.
  mcp_server: { key: 'mcp_server', stage: 'preview', defaultEnabled: false, label: 'MCP server access', description: 'Let members connect outside AI assistants to Edura over the hosted MCP server.' },
  watch_gap_analysis: { key: 'watch_gap_analysis', stage: 'preview', defaultEnabled: false, label: 'Horizon-scanning gap analysis', description: 'Compare relevant regulatory updates with your policy and contract projects and list the gaps.' },
  agent_schedules: { key: 'agent_schedules', stage: 'preview', defaultEnabled: false, label: 'Agent schedules', description: 'Run agents and workflows automatically on a recurring schedule.' },
  agent_simulation: { key: 'agent_simulation', stage: 'preview', defaultEnabled: false, label: 'Agent simulation', description: 'Test agents and workflows against sample inputs in a sandbox before publishing.' },
};

/** Phase 11 — B3 */
export const featureStage = (key: FeatureKey): FeatureStage => FEATURE_DEFINITIONS[key]?.stage ?? 'ga';
export const PREVIEW_FEATURE_KEYS: FeatureKey[] = FEATURE_KEYS.filter((k) => featureStage(k) === 'preview');

export const isFeatureKey = (k: string): k is FeatureKey => (FEATURE_KEYS as readonly string[]).includes(k);

export const FEATURE_SCOPES = ['workspace', 'groups'] as const;
export type FeatureScope = (typeof FEATURE_SCOPES)[number];

export const FeatureSettingSchema = z.object({
  key: z.enum(FEATURE_KEYS),
  enabled: z.boolean(),
  /** 'workspace': everyone (when enabled). 'groups': only members of `groupIds`. */
  scope: z.enum(FEATURE_SCOPES).default('workspace'),
  groupIds: z.array(z.string().uuid()).max(200).default([]),
}).refine((v) => v.scope !== 'groups' || v.groupIds.length > 0 || !v.enabled, { message: 'Choose at least one group, or use workspace scope' });
export type FeatureSettingInput = z.infer<typeof FeatureSettingSchema>;

export const UpdateFeaturesSchema = z.object({ features: z.array(FeatureSettingSchema).min(1).max(FEATURE_KEYS.length) });
export type UpdateFeaturesInput = z.infer<typeof UpdateFeaturesSchema>;

/** GET /features: the caller's effective flags. */
export interface FeatureFlagsDTO {
  flags: Record<FeatureKey, boolean>;
  /** Phase 11 — B1: features switched off by the workspace's plan (show an upgrade prompt rather than hiding them). */
  locked?: FeatureKey[];
  /** Phase 11 — B3: preview-stage features (the web shows a "Preview" badge wherever they appear). */
  preview?: FeatureKey[];
  /** Phase 11 — B3: features off only because an optional AI service has not been accepted by an admin. */
  servicesPending?: FeatureKey[];
}

export interface AdminFeatureDTO {
  key: FeatureKey;
  label: string;
  description: string;
  defaultEnabled: boolean;
  enabled: boolean;
  scope: FeatureScope;
  groupIds: string[];
  /** False until an admin saved an explicit setting. */
  customized: boolean;
  updatedAt: string | null;
  /** Phase 11 — B3: release stage and, for preview features, whether the workspace accepted the current preview terms. */
  stage?: FeatureStage;
  previewTermsAccepted?: boolean;
  /** Phase 11 — B3: optional AI services this feature needs that an admin has not accepted yet (the feature stays off). */
  servicesPending?: string[];
}

/** Pure rule shared by the API, the worker and tests: is the feature on for a user in these groups? */
export function evaluateFeature(
  setting: { enabled: boolean; scope: FeatureScope; groupIds: readonly string[] } | undefined,
  key: FeatureKey,
  userGroupIds: ReadonlySet<string>,
): boolean {
  if (!setting) return FEATURE_DEFINITIONS[key].defaultEnabled;
  if (!setting.enabled) return false;
  if (setting.scope === 'workspace') return true;
  return setting.groupIds.some((g) => userGroupIds.has(g));
}

// ───────────────────────── G2 Branding / G3 Notice ─────────────────────────

export const ACCENT_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const LOGO_MAX_BYTES = 256 * 1024;
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const UpdateBrandingSchema = z.object({
  displayName: z.string().trim().max(80).optional(),
  /** '' clears the override. */
  accentColor: z.union([z.literal(''), z.string().regex(ACCENT_COLOR_RE, 'Use a colour like #0f766e')]).optional(),
  loginMessage: z.string().trim().max(500).optional(),
});
export type UpdateBrandingInput = z.infer<typeof UpdateBrandingSchema>;

export interface BrandingDTO {
  displayName: string;
  accentColor: string;
  loginMessage: string;
  hasLogo: boolean;
  /** Same-origin URL with a cache-busting version; null without a logo. */
  logoUrl: string | null;
}

export const NOTICE_LEVELS = ['info', 'warning', 'critical'] as const;
export type NoticeLevel = (typeof NOTICE_LEVELS)[number];

export const UpdateNoticeSchema = z.object({
  text: z.string().trim().max(1000),
  level: z.enum(NOTICE_LEVELS).default('info'),
  active: z.boolean(),
});
export type UpdateNoticeInput = z.infer<typeof UpdateNoticeSchema>;

export interface NoticeDTO {
  active: boolean;
  text: string;
  level: NoticeLevel;
  /** Bumps whenever the text changes, so a changed notice shows again to people who dismissed the old one. */
  version: number;
  dismissed: boolean;
  updatedAt: string | null;
}

// ───────────────────────── G4 Notifications hub ─────────────────────────

export const NOTIFICATION_GROUPS = ['mentions', 'approvals', 'runs', 'sharing'] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

interface GroupRule { kinds: readonly string[]; patterns: readonly string[] }
/** SQL LIKE patterns (`%` wildcard) and exact kinds per group. A kind may belong to several groups. */
export const NOTIFICATION_GROUP_RULES: Record<NotificationGroup, GroupRule> = {
  mentions: { kinds: [], patterns: ['%mention%', 'comment.%'] },
  approvals: {
    kinds: ['space.approval', 'space.rejected', 'task.review_requested', 'task.reviewed', 'research.plan', 'intake.review',
      'schedule.needs_input', 'precedent.recommendation', 'agent_builder.approved', 'agent_builder.rejected'],
    patterns: ['%approval%', '%approve%'],
  },
  runs: {
    kinds: ['schedule.run_done', 'schedule.run_failed', 'schedule.failed', 'schedule.disabled', 'chronology.ready', 'contract.reviewed',
      'research.done', 'watch.digest', 'task.completed'],
    patterns: ['%.run_%', '%.ready', '%.done', '%.finished'],
  },
  sharing: { kinds: ['space.invite', 'space.joined', 'space.approved', 'document.share'], patterns: ['%share%', 'space.%'] },
};

const likeToRe = (p: string): RegExp => new RegExp(`^${p.replace(/[.+*?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);
const GROUP_REGEXES = Object.fromEntries(
  NOTIFICATION_GROUPS.map((g) => [g, NOTIFICATION_GROUP_RULES[g].patterns.map(likeToRe)]),
) as Record<NotificationGroup, RegExp[]>;

export function notificationGroups(kind: string): NotificationGroup[] {
  return NOTIFICATION_GROUPS.filter((g) => NOTIFICATION_GROUP_RULES[g].kinds.includes(kind) || GROUP_REGEXES[g].some((re) => re.test(kind)));
}

export const NotificationHubQuerySchema = z.object({
  group: z.enum(NOTIFICATION_GROUPS).optional(),
  unread: z.enum(['1', 'true', '0', 'false']).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type NotificationHubQuery = z.infer<typeof NotificationHubQuerySchema>;

export const MarkGroupReadSchema = z.object({ group: z.enum(NOTIFICATION_GROUPS).optional() });

export interface HubNotificationDTO {
  id: string;
  kind: string;
  groups: NotificationGroup[];
  title: string;
  body: string;
  /** In-app deep link (null when the notification has none). */
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationHubDTO {
  items: HubNotificationDTO[];
  nextCursor: string | null;
  unreadCount: number;
  /** Per group: total and unread among the caller's notifications. */
  counts: Record<NotificationGroup | 'all', { total: number; unread: number }>;
}

// ───────────────────────── G5 Space templates ─────────────────────────

export const TEMPLATE_RESOURCE_TYPES = ['project', 'thread', 'grid', 'matter', 'contract'] as const;
export type TemplateResourceType = (typeof TEMPLATE_RESOURCE_TYPES)[number];

export const TemplatePlaceholderSchema = z.object({
  resourceType: z.enum(TEMPLATE_RESOURCE_TYPES),
  label: z.string().trim().min(1).max(200),
  permission: z.enum(SHARE_PERMISSIONS).default('view'),
});
export const TemplateMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(['host', 'member']),
});

export const CreateSpaceTemplateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  /** Save an existing space: its shared resources become placeholders and its internal members are kept by role. */
  fromSpaceId: z.string().uuid().optional(),
  placeholders: z.array(TemplatePlaceholderSchema).max(100).optional(),
  members: z.array(TemplateMemberSchema).max(200).optional(),
  counterpartyName: z.string().max(200).optional(),
  requireGuestApproval: z.boolean().optional(),
});
export type CreateSpaceTemplateInput = z.infer<typeof CreateSpaceTemplateSchema>;

export const UpdateSpaceTemplateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
});

export const SpaceFromTemplateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  counterpartyName: z.string().max(200).optional(),
});
export type SpaceFromTemplateInput = z.infer<typeof SpaceFromTemplateSchema>;

export const FillPlaceholderSchema = z.object({ resourceId: z.string().uuid() });

export interface SpaceTemplateDTO {
  id: string;
  name: string;
  description: string;
  counterpartyName: string;
  requireGuestApproval: boolean;
  placeholders: Array<{ resourceType: TemplateResourceType; label: string; permission: SharePermission }>;
  members: Array<{ userId: string; name: string; email: string; role: 'host' | 'member' }>;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  canDelete: boolean;
}

/** A placeholder instance on a space created from a template. */
export interface SpacePlaceholderDTO {
  id: string;
  resourceType: TemplateResourceType;
  label: string;
  permission: SharePermission;
  filledResourceId: string | null;
}

// ───────────────────────── G7 Organisation access levels ─────────────────────────

/** view < run < edit. `run` lets an organisation use threads and grids (ask, run) without editing anything else. */
export const SPACE_ORG_LEVELS = ['view', 'run', 'edit'] as const;
export type SpaceOrgLevel = (typeof SPACE_ORG_LEVELS)[number];

export const SetOrgAccessSchema = z.object({
  /** Email domain of the organisation, e.g. "acme.com". */
  organisation: z.string().trim().toLowerCase().min(3).max(253).regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/, 'Use a domain like acme.com'),
  /** null removes the cap (guests keep the permission of each shared resource). */
  level: z.enum(SPACE_ORG_LEVELS).nullable(),
});
export type SetOrgAccessInput = z.infer<typeof SetOrgAccessSchema>;

export interface SpaceOrgAccessDTO {
  organisations: Array<{ organisation: string; level: SpaceOrgLevel | null; guests: number; pending: number }>;
}

/** The permission a guest of an organisation gets, given the permission of the shared resource. */
export function capByOrgLevel(
  resourceType: string, permission: SharePermission, level: SpaceOrgLevel | null | undefined,
): SharePermission {
  if (!level || level === 'edit') return permission;
  if (level === 'view') return 'view';
  // run: threads and grids are used by running them (which needs edit access); everything else stays read-only.
  return resourceType === 'thread' || resourceType === 'grid' ? permission : 'view';
}

export const emailDomain = (email: string): string => email.trim().toLowerCase().split('@')[1] ?? '';

/** The level set for this email's organisation in a space's metadata (`orgAccess`: domain → level), if any. Exact domain match. */
export function orgLevelFromMetadata(metadata: unknown, email: string): SpaceOrgLevel | null {
  const map = (metadata as { orgAccess?: Record<string, unknown> } | null | undefined)?.orgAccess;
  const level = map && typeof map === 'object' ? map[emailDomain(email)] : undefined;
  return (SPACE_ORG_LEVELS as readonly unknown[]).includes(level) ? (level as SpaceOrgLevel) : null;
}

// ───────────────────────── G6 View-as-guest preview ─────────────────────────

export interface SpacePreviewDTO {
  /** Who the preview is computed for. */
  as: { kind: 'guest' | 'organisation'; userId: string | null; name: string; email: string | null; organisation: string };
  space: { id: string; name: string; description: string; counterpartyName: string };
  orgLevel: SpaceOrgLevel | null;
  members: Array<{ name: string; role: 'host' | 'space_admin' | 'member' | 'guest' }>; // Phase 8 — P: space_admin
  resources: Array<{
    resourceType: TemplateResourceType | 'document' | 'custom_agent' | 'playbook' | 'workflow'; // Phase 8 — P
    resourceId: string;
    title: string;
    /** The guest's effective permission after the organisation level. */
    permission: SharePermission;
    status: 'pending' | 'approved';
    /** Approved and not screened: the guest can open it. */
    openable: boolean;
  }>;
  /** Resources that exist in the space but the guest does not see (rejected, revoked). */
  hiddenCount: number;
  readOnly: true;
}

// ───────────────────────── G8 Agents export ─────────────────────────

export const AGENTS_EXPORT_COLUMNS = [
  'Name', 'Handle', 'Owner', 'Owner email', 'Sharing', 'Shared with', 'Publish status', 'Version', 'Archived',
  'Runs', 'Last run', 'Embedded files', 'Updated',
] as const;
