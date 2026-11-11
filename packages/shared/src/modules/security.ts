// Phase 5 — Enterprise hardening: zod schemas and DTOs. Owned by agent S (docs/06-phase5-contracts.md).
import { z } from 'zod';

// ---------- Enums ----------
export const SECURITY_REGIONS = ['us', 'eu', 'uk', 'au'] as const;
export type SecurityRegion = (typeof SECURITY_REGIONS)[number];

/** Customer-managed key providers. `local` = the platform master key (default). */
export const KEY_PROVIDERS = ['local', 'vault_transit', 'aws_kms'] as const;
export type KeyProviderName = (typeof KEY_PROVIDERS)[number];
export const KEY_STATUSES = ['active', 'revoked', 'error'] as const;
export type KeyStatus = (typeof KEY_STATUSES)[number];

export const DLP_MODES = ['off', 'warn', 'redact', 'block'] as const;
export type DlpMode = (typeof DLP_MODES)[number];
/** Built-in deterministic detectors (regex + checksum + context). */
export const DLP_DETECTORS = ['email', 'phone', 'card', 'iban', 'us_ssn', 'uk_ni', 'passport'] as const;
export type DlpDetector = (typeof DLP_DETECTORS)[number];
export const DLP_DETECTOR_LABELS: Record<DlpDetector, string> = {
  email: 'Email addresses',
  phone: 'Phone numbers',
  card: 'Payment cards (Luhn)',
  iban: 'IBANs (mod-97)',
  us_ssn: 'US Social Security numbers',
  uk_ni: 'UK National Insurance numbers',
  passport: 'Passport numbers (with context)',
};

export const SIEM_KINDS = ['webhook', 'splunk_hec', 'datadog', 'sentinel'] as const;
export type SiemKind = (typeof SIEM_KINDS)[number];
export const SIEM_KIND_LABELS: Record<SiemKind, string> = {
  webhook: 'Signed JSON webhook (HMAC-SHA256)',
  splunk_hec: 'Splunk HTTP Event Collector',
  datadog: 'Datadog Logs',
  sentinel: 'Microsoft Sentinel (Logs Ingestion API)',
};

export const USAGE_LIMIT_SCOPES = ['workspace', 'user', 'feature'] as const;
export type UsageLimitScope = (typeof USAGE_LIMIT_SCOPES)[number];
export const USAGE_LIMIT_PERIODS = ['day', 'month'] as const;
export type UsageLimitPeriod = (typeof USAGE_LIMIT_PERIODS)[number];
export const USAGE_LIMIT_ACTIONS = ['warn', 'block'] as const;
export type UsageLimitAction = (typeof USAGE_LIMIT_ACTIONS)[number];

// ---------- Customer-managed keys ----------
const urlish = z.string().trim().url().max(500);
export const VaultTransitConfigSchema = z.object({
  provider: z.literal('vault_transit'),
  /** Vault address, e.g. https://vault.firm.example:8200 */
  address: urlish,
  /** A token with a policy allowing encrypt/decrypt/rewrap on the key. Write-only: never returned. */
  token: z.string().trim().min(1).max(4000),
  keyName: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9_.-]+$/, 'Letters, digits, _ . - only'),
  mount: z.string().trim().max(200).regex(/^[A-Za-z0-9_\-/]*$/).optional(),
  namespace: z.string().trim().max(200).optional(),
});
export const AwsKmsConfigSchema = z.object({
  provider: z.literal('aws_kms'),
  region: z.string().trim().min(1).max(40).regex(/^[a-z0-9-]+$/),
  /** Key ARN, key id or alias ARN. */
  keyId: z.string().trim().min(1).max(400),
  accessKeyId: z.string().trim().min(1).max(200),
  secretAccessKey: z.string().trim().min(1).max(400),
  sessionToken: z.string().trim().max(4000).optional(),
  /** Optional endpoint override (VPC endpoint, FIPS endpoint, LocalStack). */
  endpoint: urlish.optional(),
});
export const KeyConfigSchema = z.discriminatedUnion('provider', [VaultTransitConfigSchema, AwsKmsConfigSchema]);
export type KeyConfigInput = z.infer<typeof KeyConfigSchema>;
export const RotateKeySchema = z.object({
  /** Optional new key (Vault key name / KMS key id) at the same provider; omit to re-wrap with the latest version. */
  keyRef: z.string().trim().min(1).max(400).optional(),
});
export type RotateKeyInput = z.infer<typeof RotateKeySchema>;

export interface SecurityKeyDTO {
  provider: KeyProviderName;
  /** Key name / ARN (not secret). */
  keyRef: string | null;
  status: KeyStatus;
  error: string | null;
  lastCheckedAt: string | null;
  rotatedAt: string | null;
  configuredAt: string | null;
  /** Non-secret connection details (address, region, mount…). */
  details: Record<string, string>;
  /** Who holds the key, in one sentence. */
  custody: string;
}
export interface KeyTestResultDTO { ok: boolean; latencyMs: number; error: string | null }

// ---------- Region ----------
export const UpdateRegionSchema = z.object({ region: z.enum(SECURITY_REGIONS) });
export type UpdateRegionInput = z.infer<typeof UpdateRegionSchema>;
export interface RegionLocationDTO {
  region: SecurityRegion;
  /** local | s3 */
  storageDriver: string;
  /** Directory or bucket where file blobs are stored. */
  storageLocation: string;
  /** True when a region-specific location is configured (otherwise the default is used). */
  storageRegional: boolean;
  modelEndpoint: string;
  modelRegional: boolean;
}
export interface SecurityRegionDTO {
  region: SecurityRegion;
  /** The region can only change while the workspace holds no files. */
  canChange: boolean;
  fileCount: number;
  current: RegionLocationDTO;
  options: RegionLocationDTO[];
}

// ---------- DLP ----------
export const DlpCustomPatternSchema = z.object({
  name: z.string().trim().min(1).max(40).regex(/^[A-Za-z][A-Za-z0-9_ -]*$/, 'Start with a letter; letters, digits, space, _ and - only'),
  pattern: z.string().min(1).max(300),
});
export const DlpScopeSchema = z.object({
  prompts: z.boolean().default(true),
  /** Text-based uploads (txt, md, csv, html, eml, json, xml). */
  uploads: z.boolean().default(false),
  exports: z.boolean().default(false),
  /** Stricter option: also redact document passages sent to the model (changes what can be quoted in citations). */
  sources: z.boolean().default(false),
});
export const UpdateDlpPolicySchema = z.object({
  mode: z.enum(DLP_MODES),
  detectors: z.array(z.enum(DLP_DETECTORS)).max(DLP_DETECTORS.length),
  customPatterns: z.array(DlpCustomPatternSchema).max(20).default([]),
  scope: DlpScopeSchema.default({ prompts: true, uploads: false, exports: false, sources: false }),
  /** Values never flagged: exact strings, or `@domain` for emails at that domain. */
  allowList: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
});
export type UpdateDlpPolicyInput = z.infer<typeof UpdateDlpPolicySchema>;
export type DlpScope = z.infer<typeof DlpScopeSchema>;
export interface DlpPolicyDTO {
  mode: DlpMode;
  detectors: DlpDetector[];
  customPatterns: { name: string; pattern: string }[];
  scope: DlpScope;
  allowList: string[];
  updatedAt: string | null;
}
export const DlpTestSchema = z.object({ text: z.string().min(1).max(20_000) });
export interface DlpTestResultDTO {
  /** What the model would see in the current mode (redacted in redact mode). */
  output: string;
  /** Redacted preview regardless of mode. */
  redacted: string;
  counts: Record<string, number>;
  total: number;
  /** What the call would do: allow | warn | redact | block */
  outcome: 'allow' | 'warn' | 'redact' | 'block';
}

// ---------- SIEM ----------
export const SiemOptionsSchema = z.object({
  /** Sentinel: Entra tenant id, app (client) id, DCR immutable id and stream name. */
  tenantId: z.string().trim().max(100).optional(),
  clientId: z.string().trim().max(100).optional(),
  dcrImmutableId: z.string().trim().max(100).optional(),
  streamName: z.string().trim().max(200).optional(),
  /** Splunk: index and sourcetype overrides. */
  index: z.string().trim().max(100).optional(),
  sourcetype: z.string().trim().max(100).optional(),
  /** Datadog: extra tags (comma separated). */
  tags: z.string().trim().max(500).optional(),
}).default({});
export const CreateSiemDestinationSchema = z.object({
  kind: z.enum(SIEM_KINDS),
  name: z.string().trim().min(1).max(100),
  endpoint: z.string().trim().url().max(500),
  /** HMAC secret / HEC token / DD-API-KEY / Entra client secret. Write-only. */
  secret: z.string().trim().min(1).max(4000),
  options: SiemOptionsSchema,
  /** Ship events from this many days back on the first run (0 = from now). */
  backfillDays: z.number().int().min(0).max(30).default(0),
});
export type CreateSiemDestinationInput = z.infer<typeof CreateSiemDestinationSchema>;
export const UpdateSiemDestinationSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  endpoint: z.string().trim().url().max(500).optional(),
  secret: z.string().trim().min(1).max(4000).optional(),
  options: SiemOptionsSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateSiemDestinationInput = z.infer<typeof UpdateSiemDestinationSchema>;
export interface SiemDestinationDTO {
  id: string;
  kind: SiemKind;
  name: string;
  endpoint: string;
  options: Record<string, string>;
  enabled: boolean;
  status: 'ok' | 'error' | 'idle';
  lastError: string | null;
  lastShippedAt: string | null;
  /** Events shipped in total. */
  shipped: number;
  /** Consecutive failures (drives the backoff). */
  failures: number;
  nextAttemptAt: string | null;
  /** Events waiting to be shipped. */
  pending: number;
  createdAt: string;
}
export interface SiemTestResultDTO { ok: boolean; status: number | null; error: string | null; latencyMs: number }

// ---------- Usage limits ----------
export const CreateUsageLimitSchema = z.object({
  scope: z.enum(USAGE_LIMIT_SCOPES),
  /** User id (scope user) or feature name (scope feature). */
  subject: z.string().trim().min(1).max(100).nullable().optional(),
  period: z.enum(USAGE_LIMIT_PERIODS).default('month'),
  maxTokens: z.number().int().positive().max(1e12).nullable().optional(),
  maxCostUsd: z.number().positive().max(1e7).nullable().optional(),
  action: z.enum(USAGE_LIMIT_ACTIONS).default('block'),
  enabled: z.boolean().default(true),
}).refine((v) => v.maxTokens != null || v.maxCostUsd != null, { message: 'Set a token or a cost limit' })
  .refine((v) => v.scope === 'workspace' || !!v.subject, { message: 'Choose a user or feature' });
export type CreateUsageLimitInput = z.infer<typeof CreateUsageLimitSchema>;
export const UpdateUsageLimitSchema = z.object({
  period: z.enum(USAGE_LIMIT_PERIODS).optional(),
  maxTokens: z.number().int().positive().max(1e12).nullable().optional(),
  maxCostUsd: z.number().positive().max(1e7).nullable().optional(),
  action: z.enum(USAGE_LIMIT_ACTIONS).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateUsageLimitInput = z.infer<typeof UpdateUsageLimitSchema>;
export interface UsageLimitDTO {
  id: string;
  scope: UsageLimitScope;
  subject: string | null;
  /** Display name of the user, or the feature name. */
  subjectLabel: string | null;
  period: UsageLimitPeriod;
  maxTokens: number | null;
  maxCostUsd: number | null;
  action: UsageLimitAction;
  enabled: boolean;
  usage: { tokens: number; costUsd: number; periodStart: string; resetAt: string };
  /** Highest fraction of either limit used (1 = reached). */
  ratio: number;
  exceeded: boolean;
}

// ---------- Dashboard ----------
export type SecurityStatusTone = 'ok' | 'warn' | 'error' | 'off';
export interface SecurityStatusItem { id: string; label: string; value: string; tone: SecurityStatusTone; detail?: string }
export interface SecurityEventDTO {
  id: string;
  action: string;
  category: SecurityEventCategory;
  userName: string | null;
  resourceType: string | null;
  resourceId: string | null;
  ip: string | null;
  /** Counts and settings only — never matched values. */
  metadata: Record<string, unknown>;
  createdAt: string;
}
export const SECURITY_EVENT_CATEGORIES = ['failed_login', 'permission', 'share', 'addin', 'dlp', 'limit', 'key', 'config'] as const;
export type SecurityEventCategory = (typeof SECURITY_EVENT_CATEGORIES)[number];
export interface SecurityDashboardDTO {
  status: SecurityStatusItem[];
  /** Last 30 days, by category. `failed_login` is null when failed logins are not recorded. */
  counts: Record<SecurityEventCategory, number | null>;
  /** One row per day (YYYY-MM-DD), oldest first. */
  daily: { day: string; total: number; dlp: number }[];
  recent: SecurityEventDTO[];
}
export const SecurityEventsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  category: z.enum(SECURITY_EVENT_CATEGORIES).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export interface UsageLimitsResponseDTO {
  limits: UsageLimitDTO[];
  /** Feature names seen in usage_events plus the common ones, for the feature scope. */
  features: string[];
  members: { id: string; name: string; email: string }[];
}
