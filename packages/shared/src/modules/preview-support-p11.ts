// Phase 11 — B3: preview features (terms acceptance), optional AI services (data-handling opt-in), in-app support
// requests, saved insight questions and report exports, the releases panel, the sensitive-exports capability and the
// per-category public API rate limits. Browser-safe (the web app imports this module). Names and copy are generic.
import { z } from 'zod';
import { FEATURE_DEFINITIONS, type FeatureKey, type FeatureStage } from './admin-p7.js';
import type { SupportTier } from './billing.js';
import { InsightsSpecSchema, type InsightsSeriesDTO, type InsightsSpec } from './insights.js';

// ───────────────────────── Preview terms ─────────────────────────

/** Bump when the preview terms change: every workspace must accept the new version before enabling more preview features. */
export const PREVIEW_TERMS_VERSION = '2026-11-01';
/** The points of the preview terms (English source; the web shows translated text with the same keys). */
export const PREVIEW_TERMS_POINTS = ['asIs', 'changes', 'metered', 'excluded', 'feedback'] as const;
export type PreviewTermsPoint = (typeof PREVIEW_TERMS_POINTS)[number];
export const PREVIEW_TERMS_TEXT: Record<PreviewTermsPoint, string> = {
  asIs: 'Preview features are provided as is, may be incomplete and are not covered by the service level targets.',
  changes: 'A preview feature can change, be paused or be withdrawn at any time, with or without notice.',
  metered: 'Usage of preview features is metered and counts against your AI credits like any other usage.',
  excluded: 'Preview features are excluded from uptime commitments and service credits.',
  feedback: 'We may use feedback you give us about preview features to improve them.',
};

export const AcceptPreviewTermsSchema = z.object({
  version: z.string().trim().min(1).max(40),
  /** The admin ticked "I have read and accept". */
  confirm: z.literal(true),
});
export type AcceptPreviewTermsInput = z.infer<typeof AcceptPreviewTermsSchema>;

export interface PersonRefDTO { id: string; name: string; email: string }

export interface PreviewTermsAcceptanceDTO { version: string; acceptedAt: string; acceptedBy: PersonRefDTO | null }
export interface PreviewTermsDTO {
  version: string;
  /** The current version is accepted for this workspace. */
  accepted: boolean;
  acceptance: PreviewTermsAcceptanceDTO | null;
  /** Every acceptance, newest first. */
  history: PreviewTermsAcceptanceDTO[];
  previewFeatures: { key: FeatureKey; label: string; description: string }[];
}

// ───────────────────────── Optional AI services ─────────────────────────

/** Optional services whose data handling differs from the standard commitments. Each is off until an admin accepts it. */
export const AI_SERVICE_IDS = ['web_search_provider', 'browser_dictation'] as const;
export type AiServiceId = (typeof AI_SERVICE_IDS)[number];

export interface AiServiceDefinition {
  id: AiServiceId;
  name: string;
  description: string;
  /** Feature switches that stay off until the service is accepted (and on). */
  features: FeatureKey[];
  /** Where the data is processed. */
  region: string;
  /** How long the provider keeps the data. */
  retention: string;
  /** Who processes the data (in addition to Edura). Resolved at runtime where configurable. */
  subprocessors: string[];
  /** What leaves the workspace and why. */
  dataHandling: string;
  /** Suitable for protected health information. */
  hipaaEligible: boolean;
  /** Bumped when the disclosure changes: a new version needs a new acceptance. */
  version: string;
}

export const AI_SERVICES: Record<AiServiceId, AiServiceDefinition> = {
  web_search_provider: {
    id: 'web_search_provider', name: 'Web search provider',
    description: 'Lets Assist, agents and connected assistants search the open web as a source.',
    features: ['web_search'],
    region: 'Global: the provider may process queries outside your selected data region.',
    retention: 'Search queries may be kept by the provider for up to 30 days for abuse monitoring.',
    subprocessors: ['The configured web search provider'],
    dataHandling: 'The search query text (never your documents) is sent to the provider. Results are stored with the answer as citations.',
    hipaaEligible: false, version: '2026-11-01',
  },
  browser_dictation: {
    id: 'browser_dictation', name: 'Browser dictation',
    description: 'Voice input in the prompt box, using the speech recognition built into the browser.',
    features: ['dictation'],
    region: 'Decided by the browser vendor; audio may be processed outside your selected data region.',
    retention: 'Set by the browser vendor’s speech service; Edura never receives or stores the audio.',
    subprocessors: ['The browser vendor’s speech recognition service'],
    dataHandling: 'Audio goes from the browser straight to the vendor’s speech service; only the transcribed text reaches Edura.',
    hipaaEligible: false, version: '2026-11-01',
  },
};
export const isAiServiceId = (v: string): v is AiServiceId => (AI_SERVICE_IDS as readonly string[]).includes(v);
/** Services that gate a feature switch. */
export const servicesForFeature = (key: FeatureKey): AiServiceId[] => AI_SERVICE_IDS.filter((id) => AI_SERVICES[id].features.includes(key));

export const AcceptAiServiceSchema = z.object({ version: z.string().trim().min(1).max(40), confirm: z.literal(true) });
export type AcceptAiServiceInput = z.infer<typeof AcceptAiServiceSchema>;
export const SetAiServiceSchema = z.object({ enabled: z.boolean() });

export type AiServiceStatus = 'not_accepted' | 'enabled' | 'disabled';
export interface AiServiceDTO extends AiServiceDefinition {
  status: AiServiceStatus;
  /** The accepted version is older than the current disclosure: accept again to re-enable. */
  needsReacceptance: boolean;
  acceptedVersion: string | null;
  acceptedAt: string | null;
  acceptedBy: PersonRefDTO | null;
  featureLabels: string[];
}
/** For every member: which services are on (the web shows a notice where one is used). */
export interface AiServiceNoticeDTO { id: AiServiceId; name: string; enabled: boolean; region: string; dataHandling: string; subprocessors: string[] }

// ───────────────────────── Support ─────────────────────────

export const SUPPORT_SEVERITIES = ['S1', 'S2', 'S3', 'S4'] as const;
export type SupportSeverity = (typeof SUPPORT_SEVERITIES)[number];
export const SUPPORT_CATEGORIES = ['bug', 'question', 'access', 'billing', 'data', 'performance', 'security', 'feature_request', 'other'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];
export const SUPPORT_STATUSES = ['open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];
export const SUPPORT_OBJECT_TYPES = ['thread', 'project', 'file', 'matter', 'contract', 'grid', 'workflow', 'document', 'agent_run', 'other'] as const;
export type SupportObjectType = (typeof SUPPORT_OBJECT_TYPES)[number];
export const SUPPORT_MAX_ATTACHMENTS = 5;
export const SUPPORT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Target first-response and resolution times (hours; null = handled through the roadmap) by support tier and severity. */
export const SUPPORT_TARGETS: Record<SupportTier, Record<SupportSeverity, { responseHours: number; resolutionHours: number | null }>> = {
  community: { S1: { responseHours: 24, resolutionHours: 168 }, S2: { responseHours: 48, resolutionHours: 336 }, S3: { responseHours: 72, resolutionHours: null }, S4: { responseHours: 120, resolutionHours: null } },
  standard: { S1: { responseHours: 4, resolutionHours: 48 }, S2: { responseHours: 8, resolutionHours: 168 }, S3: { responseHours: 24, resolutionHours: 504 }, S4: { responseHours: 48, resolutionHours: null } },
  priority: { S1: { responseHours: 2, resolutionHours: 24 }, S2: { responseHours: 4, resolutionHours: 168 }, S3: { responseHours: 24, resolutionHours: 504 }, S4: { responseHours: 48, resolutionHours: null } },
  dedicated: { S1: { responseHours: 1, resolutionHours: 12 }, S2: { responseHours: 2, resolutionHours: 72 }, S3: { responseHours: 8, resolutionHours: 336 }, S4: { responseHours: 24, resolutionHours: null } },
};

const optionalUuid = z.union([z.literal(''), z.string().uuid()]).optional().transform((v) => v || undefined);
/** Multipart fields arrive as strings; the same schema serves JSON. */
export const CreateSupportRequestSchema = z.object({
  subject: z.string().trim().min(3).max(200),
  description: z.string().trim().min(10).max(10_000),
  severity: z.enum(SUPPORT_SEVERITIES),
  category: z.enum(SUPPORT_CATEGORIES),
  objectType: z.union([z.literal(''), z.enum(SUPPORT_OBJECT_TYPES)]).optional().transform((v) => v || undefined),
  objectId: optionalUuid,
  /** An in-app path to the affected item, e.g. /vault/<id> (absolute URLs are refused). */
  objectLink: z.union([z.literal(''), z.string().trim().max(500).regex(/^\/[^/\\]/, 'validation.appPath')]).optional().transform((v) => v || undefined),
});
export type CreateSupportRequestInput = z.infer<typeof CreateSupportRequestSchema>;

export const UpdateSupportRequestSchema = z.object({
  status: z.enum(SUPPORT_STATUSES).optional(),
  severity: z.enum(SUPPORT_SEVERITIES).optional(),
}).refine((v) => v.status !== undefined || v.severity !== undefined, { message: 'Nothing to change' });
export const SupportCommentSchema = z.object({ body: z.string().trim().min(1).max(10_000) });
export const SupportListQuerySchema = z.object({
  status: z.enum(['active', ...SUPPORT_STATUSES]).optional(),
  scope: z.enum(['mine', 'workspace']).optional(),
});

export interface SupportRequestSummaryDTO {
  id: string;
  reference: string;
  subject: string;
  severity: SupportSeverity;
  category: SupportCategory;
  status: SupportStatus;
  createdBy: PersonRefDTO | null;
  workspace: { id: string; name: string };
  commentCount: number;
  /** When the first response is due (from the tier's targets), and whether it was met. */
  responseDueAt: string | null;
  firstResponseAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface SupportCommentDTO { id: string; author: PersonRefDTO | null; authorName: string; fromSupport: boolean; body: string; createdAt: string }
export interface SupportAttachmentDTO { id: string; name: string; sizeBytes: number; mimeType: string }
export interface SupportRequestDetailDTO extends SupportRequestSummaryDTO {
  description: string;
  object: { type: SupportObjectType | null; id: string | null; link: string | null };
  comments: SupportCommentDTO[];
  attachments: SupportAttachmentDTO[];
  supportTier: SupportTier;
  /** The caller can change status (an admin of the workspace, the requester for resolve/reopen, or a support operator). */
  canManage: boolean;
  viewerIsOperator: boolean;
}
export interface SupportOverviewDTO {
  tier: SupportTier;
  planName: string;
  targets: Record<SupportSeverity, { responseHours: number; resolutionHours: number | null }>;
  /** The public status page path (another page shows component health and uptime). */
  statusPagePath: string;
  operator: boolean;
  openCount: number;
}

// ───────────────────────── Saved insight questions / reports ─────────────────────────

export const SaveInsightQuestionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** The natural-language question it came from (optional, for reference). */
  question: z.string().trim().max(500).default(''),
  spec: InsightsSpecSchema,
  scheduleWeekly: z.boolean().default(false),
  /** 0 = Sunday … 6 = Saturday (UTC). */
  scheduleDay: z.number().int().min(0).max(6).default(1),
});
export type SaveInsightQuestionInput = z.infer<typeof SaveInsightQuestionSchema>;
export const UpdateInsightQuestionSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  spec: InsightsSpecSchema.optional(),
  scheduleWeekly: z.boolean().optional(),
  scheduleDay: z.number().int().min(0).max(6).optional(),
});

export interface SavedInsightQuestionDTO {
  id: string;
  name: string;
  question: string;
  spec: InsightsSpec;
  scheduleWeekly: boolean;
  scheduleDay: number;
  lastRunAt: string | null;
  lastSentAt: string | null;
  createdBy: PersonRefDTO | null;
  createdAt: string;
}
export interface SavedInsightRunDTO { question: SavedInsightQuestionDTO; answer: string; series: InsightsSeriesDTO }

export const INSIGHTS_REPORT_FORMATS = ['docx', 'pptx'] as const;
export type InsightsReportFormat = (typeof INSIGHTS_REPORT_FORMATS)[number];
export const InsightsReportQuerySchema = z.object({
  format: z.enum(INSIGHTS_REPORT_FORMATS),
  days: z.string().max(4).optional(),
  /** Optional: report one saved question instead of the overview. */
  questionId: z.string().uuid().optional(),
});

// ───────────────────────── Releases (preview rollout) ─────────────────────────

export type ReleaseRolloutState = 'terms_required' | 'off' | 'groups' | 'workspace';
export interface ReleaseFeatureDTO {
  key: FeatureKey;
  label: string;
  description: string;
  stage: FeatureStage;
  state: ReleaseRolloutState;
  /** Groups the feature is limited to (state 'groups'). */
  groupCount: number;
  /** Metered use in the last 30 days (actions recorded for the feature) and distinct people. */
  usage30d: { actions: number; users: number };
  updatedAt: string | null;
}
export interface ReleasesDTO { termsVersion: string; termsAccepted: boolean; features: ReleaseFeatureDTO[] }

/** Audit actions that count as use of a preview feature (for metering in the releases panel). */
export const PREVIEW_USAGE_ACTIONS: Partial<Record<FeatureKey, string[]>> = {
  mcp_server: ['mcp.tool_call'],
  watch_gap_analysis: ['watch.gap_analysis'],
  agent_schedules: ['schedule.run', 'schedule.create'],
  agent_simulation: ['simulation.run'],
};

// ───────────────────────── Sensitive exports ─────────────────────────

/** Roles that may hold the sensitive-exports capability (owners always do). */
export const SENSITIVE_EXPORT_ROLE_CHOICES = ['owner', 'admin', 'member'] as const;
export type SensitiveExportRole = (typeof SENSITIVE_EXPORT_ROLE_CHOICES)[number];
export const DEFAULT_SENSITIVE_EXPORT_ROLES: SensitiveExportRole[] = ['owner', 'admin'];
export const UpdateExportPolicySchema = z.object({
  roles: z.array(z.enum(SENSITIVE_EXPORT_ROLE_CHOICES)).min(1).max(3).refine((r) => r.includes('owner'), { message: 'validation.ownerRequired' }),
});
export interface ExportPolicyDTO {
  roles: SensitiveExportRole[];
  /** The caller's own role holds the capability. */
  canExport: boolean;
  updatedAt: string | null;
}
export const SetKeySensitiveExportsSchema = z.object({ enabled: z.boolean() });

// ───────────────────────── Per-category API rate limits ─────────────────────────

export const API_RATE_CATEGORIES = ['completion', 'vault', 'audit', 'history', 'client_matters', 'intake', 'other'] as const;
export type ApiRateCategory = (typeof API_RATE_CATEGORIES)[number];
/** Requests per minute per workspace at a 1× plan multiplier. `other` has no category limit (the per-key limit still applies). */
export const API_RATE_DEFAULTS: Record<ApiRateCategory, number | null> = {
  completion: 20, vault: 60, audit: 60, history: 10, client_matters: 150, intake: 60, other: null,
};
/** Category limits scale with the plan. */
export const API_RATE_PLAN_MULTIPLIER: Record<string, number> = { trial: 0.5, team: 1, business: 2, enterprise: 4 };

/** Category of a /api/v1 route path (Express style, e.g. `/api/v1/threads/:id/messages`). */
export function apiRateCategory(path: string): ApiRateCategory {
  const p = path.replace(/^\/api/, '');
  if (/^\/v1\/(threads|agents|research|workflows\/[^/]+\/runs|playbooks\/[^/]+\/review|contracts\/[^/]+\/review|grids\/[^/]+\/run)/.test(p)) return 'completion';
  if (/^\/v1\/(projects|files)(\/|$)/.test(p)) return 'vault';
  if (/^\/v1\/audit/.test(p)) return 'audit';
  if (/^\/v1\/(usage|query-history)/.test(p)) return 'history';
  if (/^\/v1\/client-matters/.test(p)) return 'client_matters';
  if (/^\/v1\/intake/.test(p)) return 'intake';
  return 'other';
}

/** Parses an override like `audit=3,vault=5` (absolute per-minute limits; used by tests and self-hosted tuning). */
export function parseApiRateOverrides(raw: string | undefined): Partial<Record<ApiRateCategory, number>> {
  const out: Partial<Record<ApiRateCategory, number>> = {};
  for (const part of (raw ?? '').split(',')) {
    const [k, v] = part.split('=').map((x) => x.trim());
    const n = Number(v);
    if (k && (API_RATE_CATEGORIES as readonly string[]).includes(k) && Number.isFinite(n) && n > 0) out[k as ApiRateCategory] = Math.floor(n);
  }
  return out;
}

/** The effective per-minute limit for a category (null = no category limit). */
export function apiRateLimitFor(category: ApiRateCategory, planId: string | null, overrides: Partial<Record<ApiRateCategory, number>> = {}): number | null {
  if (overrides[category]) return overrides[category]!;
  const base = API_RATE_DEFAULTS[category];
  if (base == null) return null;
  const mult = API_RATE_PLAN_MULTIPLIER[planId ?? ''] ?? 1;
  return Math.max(1, Math.round(base * mult));
}

/** Label for a feature key (used by the releases panel and the preview list). */
export const featureLabel = (key: FeatureKey): string => FEATURE_DEFINITIONS[key]?.label ?? key;
