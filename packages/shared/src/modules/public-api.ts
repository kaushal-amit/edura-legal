// Phase 6 — Public API & webhooks (agent P). See docs/07-phase6-contracts.md.
//
// Three parts:
//  1. Settings (cookie) contracts: API keys and webhook endpoints (zod v3, like the other internal schemas).
//  2. The public /api/v1 contract: request and response schemas written with zod v4 (`zod/v4`, shipped inside
//     zod 3.25), so the OpenAPI document is generated from them with `z.toJSONSchema`. These DTOs are the
//     stable public shapes; internal DTOs are mapped onto them and never returned as-is.
//  3. `V1_ROUTES` + `buildOpenApiDocument()`: the route table the API serves at /api/v1/openapi.json and the
//     SDK generates its types from.
// Browser-safe: no Node imports (the web app imports this module).
import { z } from 'zod';
import { z as z4 } from 'zod/v4';
import { DOMAIN_EVENT_TYPES, FILE_STATUSES, GRID_COLUMN_TYPES, KNOWLEDGE_SOURCE_IDS, MODEL_TIERS } from '../enums.js';
import { INTAKE_PRIORITIES, INTAKE_REQUEST_STATUSES } from './intake.js'; // Phase 11 — B3

// ───────────────────────── 1. Keys, scopes, webhooks (Settings) ─────────────────────────

/** Full key: `edk_live_<8 hex>_<secret>`; the lookup prefix is `edk_live_<8 hex>`. */
export const API_KEY_PREFIX = 'edk_live_';
export const API_KEY_RE = /^edk_live_([0-9a-f]{8})_([A-Za-z0-9_-]{32,128})$/;

export const API_SCOPES = [
  'files:read', 'files:write', 'assist', 'grids', 'contracts', 'intake', 'research', 'agents', 'documents:read', 'events:read',
  // Phase 8 — M
  'usage:read', 'history:read',
  // Phase 11 — B1
  'billing:read',
  // Phase 11 — B3
  'audit:read', 'client_matters',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const API_SCOPE_LABELS: Record<ApiScope, string> = {
  'files:read': 'Read projects, files and extracted text',
  'files:write': 'Create projects and upload files',
  assist: 'Ask Assist (threads and messages)',
  grids: 'Create and read review grids',
  contracts: 'Upload contracts, run reviews, read findings',
  intake: 'Submit and read intake requests',
  research: 'Start, approve and read research runs',
  agents: 'Start, approve and read agent runs',
  'documents:read': 'Read documents',
  'events:read': 'List workspace events (admins only)',
  'usage:read': 'Read workspace usage and cost reports (admins only)',
  'history:read': 'Read your own Assist query history',
  'billing:read': 'Read the plan, credits and invoices (admins only)',
  'audit:read': 'Query the workspace audit log (admins only; the key also needs the sensitive-exports capability)',
  client_matters: 'Create, update and delete client-matter numbers (admins only)',
};
/** Scopes only workspace owners and admins may grant (workspace-wide data). */
export const ADMIN_ONLY_SCOPES: readonly ApiScope[] = ['events:read', 'usage:read', 'billing:read', 'audit:read', 'client_matters'];
/** A held scope that implies another one. */
export const SCOPE_IMPLIES: Partial<Record<ApiScope, ApiScope[]>> = { 'files:write': ['files:read'] };
export function hasScope(held: readonly string[], needed: ApiScope): boolean {
  return held.includes(needed) || held.some((s) => (SCOPE_IMPLIES[s as ApiScope] ?? []).includes(needed));
}

export const API_KEY_DEFAULT_RATE = 120;
export const API_KEY_MAX_RATE = 1000;

export const CreateApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_SCOPES)).min(1).max(API_SCOPES.length),
  rateLimitPerMinute: z.number().int().min(10).max(API_KEY_MAX_RATE).default(API_KEY_DEFAULT_RATE),
  /** Days until the key expires; omit for no expiry. */
  expiresInDays: z.number().int().min(1).max(730).optional(),
  /** Phase 11 — B3: grant the sensitive-exports capability (audit-log query; admins only). */
  sensitiveExports: z.boolean().default(false),
});
export type CreateApiKeyInput = z.infer<typeof CreateApiKeySchema>;

export interface ApiKeyDTO {
  id: string;
  name: string;
  /** Public lookup id, e.g. `edk_live_ab12cd34` (never the secret). */
  prefix: string;
  scopes: ApiScope[];
  rateLimitPerMinute: number;
  createdBy: { id: string; name: string; email: string } | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
  /** Phase 11 — B3: the key holds the sensitive-exports capability. */
  sensitiveExports?: boolean;
}
/** Returned once, on creation. `key` is never shown again. */
export interface ApiKeyCreatedDTO { apiKey: ApiKeyDTO; key: string }

/** `*` = every event type. `webhook.test` is only sent by "Send test". */
export const WEBHOOK_EVENT_CHOICES = ['*', ...DOMAIN_EVENT_TYPES] as const;
export const WEBHOOK_TEST_EVENT = 'webhook.test';
export const WEBHOOK_MAX_ATTEMPTS = 8;
/** Retry delays after each failed attempt (ms): 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h ≈ 27.6 h, then dead. */
export const WEBHOOK_RETRY_DELAYS_MS = [5_000, 300_000, 1_800_000, 7_200_000, 18_000_000, 36_000_000, 36_000_000] as const;
/** Consecutive failed attempts after which an endpoint shows as `failing` (it keeps receiving deliveries). */
export const WEBHOOK_FAILING_AFTER = 5;
export const WEBHOOK_RESPONSE_MAX_BYTES = 2048;

const webhookUrl = z.string().trim().url().max(2000);
const webhookEvents = z.array(z.enum(WEBHOOK_EVENT_CHOICES)).min(1).max(WEBHOOK_EVENT_CHOICES.length);
export const CreateWebhookEndpointSchema = z.object({
  url: webhookUrl,
  description: z.string().trim().max(500).default(''),
  events: webhookEvents.default(['*']),
  enabled: z.boolean().default(true),
});
export type CreateWebhookEndpointInput = z.infer<typeof CreateWebhookEndpointSchema>;
export const UpdateWebhookEndpointSchema = z.object({
  url: webhookUrl.optional(),
  description: z.string().trim().max(500).optional(),
  events: webhookEvents.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateWebhookEndpointInput = z.infer<typeof UpdateWebhookEndpointSchema>;
export const WebhookDeliveryQuerySchema = z.object({
  status: z.enum(['pending', 'delivered', 'failed', 'dead']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export interface WebhookEndpointDTO {
  id: string;
  url: string;
  description: string;
  events: string[];
  enabled: boolean;
  status: 'active' | 'failing' | 'disabled';
  failureCount: number;
  lastDeliveryAt: string | null;
  /** True while the previous secret is still accepted after a rotation (signatures carry both). */
  rotating: boolean;
  createdAt: string;
  updatedAt: string;
}
/** Returned on creation and on rotation. The secret is never shown again. */
export interface WebhookSecretDTO { endpoint: WebhookEndpointDTO; secret: string }
export interface WebhookDeliveryDTO {
  id: string;
  endpointId: string;
  eventId: string | null;
  type: string;
  attempt: number;
  status: 'pending' | 'delivered' | 'failed' | 'dead';
  responseStatus: number | null;
  error: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Detail view only. */
  payload?: Record<string, unknown>;
  responseBody?: string | null;
}
export interface WebhookDeliveryPageDTO { items: WebhookDeliveryDTO[]; nextCursor: string | null }
export interface WebhookTestResultDTO { ok: boolean; status: number | null; durationMs: number; error: string | null; delivery: WebhookDeliveryDTO }

// ───────────────────────── 2. Public v1 schemas (zod v4) ─────────────────────────

/** Response components (output shapes). */
export const v1Responses = z4.registry<{ id: string; description?: string }>();
/** Request components (input shapes: defaults make fields optional). */
export const v1Requests = z4.registry<{ id: string; description?: string }>();

const isoDate = () => z4.string().meta({ format: 'date-time' });
const uuid4 = () => z4.string().uuid();
const res = <T extends z4.ZodType>(id: string, schema: T, description?: string): T => { v1Responses.add(schema, { id, description }); return schema; };
const req = <T extends z4.ZodType>(id: string, schema: T, description?: string): T => { v1Requests.add(schema, { id, description }); return schema; };

export const V1_ERROR_TYPES = [
  'invalid_request', 'authentication_error', 'permission_denied', 'not_found', 'conflict', 'payload_too_large',
  'unprocessable', 'rate_limited', 'api_error',
] as const;
export type V1ErrorType = (typeof V1_ERROR_TYPES)[number];
export const V1Error = res('Error', z4.object({
  error: z4.object({ type: z4.enum(V1_ERROR_TYPES), message: z4.string(), details: z4.unknown().optional() }),
}), 'Every error response has this shape.');

export const V1Me = res('Me', z4.object({
  user: z4.object({ id: z4.string(), name: z4.string(), email: z4.string() }),
  workspace: z4.object({ id: z4.string(), name: z4.string() }),
  role: z4.string(),
  apiKey: z4.object({
    id: z4.string(), name: z4.string(), prefix: z4.string(), scopes: z4.array(z4.string()), rateLimitPerMinute: z4.number().int(),
    expiresAt: isoDate().nullable(),
  }),
}));

export const V1Citation = res('Citation', z4.object({
  index: z4.number().int(),
  kind: z4.enum(['file', 'source']),
  fileId: z4.string().nullable(),
  fileName: z4.string().nullable(),
  page: z4.number().int().nullable(),
  sourceId: z4.string().nullable(),
  title: z4.string().nullable(),
  url: z4.string().nullable(),
  quote: z4.string(),
  verification: z4.enum(['verified', 'partial', 'unsupported', 'unchecked']),
}));

export const V1Project = res('Project', z4.object({
  id: z4.string(), name: z4.string(), description: z4.string(), isKnowledgeBase: z4.boolean(),
  fileCount: z4.number().int(), readyCount: z4.number().int(), createdAt: isoDate(), updatedAt: isoDate(),
}));
export const V1File = res('File', z4.object({
  id: z4.string(), projectId: z4.string().nullable(), name: z4.string(), ext: z4.string(), mimeType: z4.string(), sizeBytes: z4.number(),
  status: z4.enum(FILE_STATUSES), error: z4.string().nullable(), pageCount: z4.number().int().nullable(),
  summary: z4.string().nullable(), docType: z4.string().nullable(), createdAt: isoDate(),
}));
export const V1FileText = res('FileText', z4.object({
  fileId: z4.string(), name: z4.string(), text: z4.string(),
  pages: z4.array(z4.object({ page: z4.number().int(), charStart: z4.number().int(), charEnd: z4.number().int() })),
}));

export const V1Message = res('Message', z4.object({
  id: z4.string(), role: z4.enum(['user', 'assistant']), content: z4.string(), citations: z4.array(V1Citation),
  outputKind: z4.enum(['answer', 'plan', 'draft']).nullable(), draft: z4.string().nullable(), model: z4.string().nullable(), createdAt: isoDate(),
}));
export const V1Thread = res('Thread', z4.object({
  id: z4.string(), title: z4.string(), updatedAt: isoDate(), messages: z4.array(V1Message),
}));
export const V1AssistAnswer = res('AssistAnswer', z4.object({ threadId: z4.string(), message: V1Message }),
  'The assistant reply (non-streaming). With `stream: true` the same message arrives in the final `message.done` event.');

export const V1GridColumn = res('GridColumn', z4.object({
  id: z4.string(), title: z4.string(), prompt: z4.string(), type: z4.enum(GRID_COLUMN_TYPES), options: z4.array(z4.string()).nullable(),
}));
export const V1GridCell = res('GridCell', z4.object({
  rowId: z4.string(), columnId: z4.string(), status: z4.string(), value: z4.string().nullable(), verdict: z4.string().nullable(),
  rationale: z4.string().nullable(), citations: z4.array(V1Citation), error: z4.string().nullable(),
}));
export const V1GridSummary = res('GridSummary', z4.object({
  id: z4.string(), projectId: z4.string().nullable(), name: z4.string(), rowCount: z4.number().int(), columnCount: z4.number().int(), updatedAt: isoDate(),
}));
export const V1Grid = res('Grid', V1GridSummary.extend({
  columns: z4.array(V1GridColumn),
  rows: z4.array(z4.object({ id: z4.string(), fileId: z4.string(), fileName: z4.string() })),
  cells: z4.array(V1GridCell),
  /** True while any cell is pending or running. */
  running: z4.boolean(),
}));

export const V1ContractFinding = res('ContractFinding', z4.object({
  id: z4.string(), ruleTitle: z4.string(), severity: z4.string(), label: z4.string().nullable(), status: z4.string(),
  clauseText: z4.string().nullable(), explanation: z4.string().nullable(), suggestedRedline: z4.string().nullable(),
  citations: z4.array(V1Citation), error: z4.string().nullable(), updatedAt: isoDate(),
}));
export const V1ContractSummary = res('ContractSummary', z4.object({
  id: z4.string(), title: z4.string(), counterparty: z4.string(), contractType: z4.string(), status: z4.string(),
  playbookId: z4.string().nullable(), projectId: z4.string().nullable(), matterId: z4.string().nullable(),
  fileId: z4.string(), fileName: z4.string(), versionNumber: z4.number().int(), riskLevel: z4.string().nullable(),
  pendingFindings: z4.number().int(), createdAt: isoDate().nullable(), updatedAt: isoDate().nullable(),
}));
export const V1Contract = res('Contract', V1ContractSummary.extend({
  summary: z4.string().nullable(), error: z4.string().nullable(), findings: z4.array(V1ContractFinding),
}));
export const V1ReviewStarted = res('ReviewStarted', z4.object({ pending: z4.number().int() }));

export const V1IntakeType = res('IntakeRequestType', z4.object({
  id: z4.string(), name: z4.string(), description: z4.string(),
  fields: z4.array(z4.object({
    key: z4.string(), label: z4.string(), type: z4.string(), required: z4.boolean(), options: z4.array(z4.string()).optional(),
  })),
}));
export const V1IntakeRequest = res('IntakeRequest', z4.object({
  id: z4.string(), reference: z4.string(), title: z4.string(), typeId: z4.string().nullable(), typeName: z4.string().nullable(),
  status: z4.string(), priority: z4.string(), channel: z4.string(), requesterName: z4.string(), requesterEmail: z4.string(),
  assigneeName: z4.string().nullable(), dueAt: isoDate().nullable(), resolution: z4.string().nullable(),
  description: z4.string().optional(), answers: z4.record(z4.string(), z4.unknown()).optional(),
  createdAt: isoDate().nullable(), updatedAt: isoDate().nullable(),
}));
export const V1IntakeSubmitted = res('IntakeSubmitted', z4.object({ id: z4.string(), reference: z4.string() }));

export const V1ResearchRun = res('ResearchRun', z4.object({
  id: z4.string(), title: z4.string(), question: z4.string(), status: z4.string(), jurisdictions: z4.array(z4.string()),
  sources: z4.array(z4.string()), projectIds: z4.array(z4.string()),
  plan: z4.array(z4.object({
    id: z4.string(), question: z4.string(),
    searches: z4.array(z4.object({ id: z4.string(), source: z4.string(), query: z4.string(), status: z4.string() })),
  })).optional(),
  report: z4.string().nullable().optional(), citations: z4.array(V1Citation).optional(), error: z4.string().nullable().optional(),
  notes: z4.array(z4.string()).optional(), createdAt: isoDate(), updatedAt: isoDate(),
}));

export const V1PlanStep = res('PlanStep', z4.object({
  id: z4.string(), title: z4.string(), detail: z4.string().optional(), kind: z4.string(), status: z4.string().optional(),
}));
export const V1AgentRun = res('AgentRun', z4.object({
  id: z4.string(), task: z4.string(), status: z4.string(), plan: z4.array(V1PlanStep), workflowId: z4.string().nullable(),
  pendingQuestion: z4.object({ questionId: z4.string(), question: z4.string(), options: z4.array(z4.string()).optional() }).nullable(),
  output: z4.string().nullable(), citations: z4.array(V1Citation), error: z4.string().nullable(), createdAt: isoDate(), updatedAt: isoDate(),
}));

export const V1Document = res('Document', z4.object({
  id: z4.string(), title: z4.string(), projectId: z4.string().nullable(), matterId: z4.string().nullable(), version: z4.number().int(),
  /** Plain-text projection (detail only). */
  contentText: z4.string().optional(), createdAt: isoDate(), updatedAt: isoDate(),
}));

/** The event envelope: items of GET /v1/events and the body of every webhook delivery. */
export const V1Event = res('Event', z4.object({
  id: z4.string(),
  type: z4.string().meta({ description: `One of: ${DOMAIN_EVENT_TYPES.join(', ')} (and \`${WEBHOOK_TEST_EVENT}\` for test sends).` }),
  timestamp: isoDate(),
  workspaceId: z4.string(),
  resource: z4.object({ type: z4.string(), id: z4.string() }),
  data: z4.record(z4.string(), z4.unknown()),
}));
export const V1EventPage = res('EventPage', z4.object({ data: z4.array(V1Event), nextCursor: z4.string().nullable() }));

// Phase 8 — M: review-table rows and cells, custom-agent and workflow runs, playbook review, usage, query history.
export const V1GridRow = res('GridRow', z4.object({ id: z4.string(), fileId: z4.string(), fileName: z4.string() }));
export const V1CustomAgent = res('CustomAgent', z4.object({
  id: z4.string(), name: z4.string(), handle: z4.string(), description: z4.string(), version: z4.number().int(),
  inputs: z4.array(z4.object({ key: z4.string(), label: z4.string(), required: z4.boolean() })),
  updatedAt: isoDate(),
}));
export const V1Workflow = res('Workflow', z4.object({
  id: z4.string(), name: z4.string(), description: z4.string(), category: z4.string(), version: z4.number().int(), updatedAt: isoDate(),
}));
export const V1Playbook = res('Playbook', z4.object({
  id: z4.string(), name: z4.string(), description: z4.string(), contractType: z4.string(), partySide: z4.string(), ruleCount: z4.number().int(),
}));
export const V1Usage = res('Usage', z4.object({
  days: z4.number().int(),
  totals: z4.object({ calls: z4.number().int(), inputTokens: z4.number(), outputTokens: z4.number(), costUsd: z4.number(), activeUsers: z4.number().int() }),
  byFeature: z4.array(z4.object({ feature: z4.string(), calls: z4.number().int(), costUsd: z4.number() })),
  byDay: z4.array(z4.object({ day: z4.string(), calls: z4.number().int(), costUsd: z4.number() })),
  byMatter: z4.array(z4.object({ matterId: z4.string().nullable(), clientMatterId: z4.string().nullable(), label: z4.string(), calls: z4.number().int(), costUsd: z4.number() })),
}), 'Estimated cost uses list prices per model tier; it is an estimate, not a bill.');
// Phase 11 — B1: plan, seats, credits and invoices (billing:read).
export const V1BillingSubscription = res('BillingSubscription', z4.object({
  planId: z4.string(), planName: z4.string(), status: z4.enum(['trialing', 'active', 'past_due', 'canceled']), access: z4.enum(['full', 'read_only', 'suspended']),
  interval: z4.enum(['month', 'year']), seatsFull: z4.number().int().nullable(), seatsViewer: z4.number().int().nullable(),
  currentPeriodStart: isoDate(), currentPeriodEnd: isoDate(), trialEndsAt: isoDate().nullable(), cancelAtPeriodEnd: z4.boolean(),
  credits: z4.object({ unlimited: z4.boolean(), balance: z4.number(), allowance: z4.number().nullable(), usedThisPeriod: z4.number() }),
  limits: z4.record(z4.string(), z4.number().nullable()),
}), 'Credits: 1 credit = USD 0.01 of model cost at list prices.');
export const V1BillingInvoice = res('BillingInvoice', z4.object({
  id: z4.string(), number: z4.string(), status: z4.enum(['draft', 'open', 'paid', 'void']), currency: z4.string(), totalCents: z4.number().int(),
  issuedAt: isoDate().nullable(), dueAt: isoDate().nullable(), paidAt: isoDate().nullable(),
}));
export const V1QueryHistoryItem = res('QueryHistoryItem', z4.object({
  messageId: z4.string(), threadId: z4.string(), threadTitle: z4.string(), query: z4.string(), createdAt: isoDate(),
}));

// Phase 11 — B3: Vault search, project members, client matters, audit log, intake comments.
export const V1SearchHit = res('SearchHit', z4.object({
  fileId: z4.string(), fileName: z4.string(), page: z4.number().int().nullable(), section: z4.string().nullable(), text: z4.string(), score: z4.number(),
}), 'A passage of a ready file that matches the query (hybrid semantic and keyword search).');
export const V1ProjectMember = res('ProjectMember', z4.object({
  principalType: z4.enum(['user', 'group', 'workspace']), principalId: z4.string(), name: z4.string(), detail: z4.string(),
  permission: z4.enum(['view', 'edit']), createdAt: isoDate().nullable(),
}));
export const V1ClientMatter = res('ClientMatter', z4.object({
  id: z4.string(), clientNumber: z4.string(), matterNumber: z4.string(), clientName: z4.string(), matterName: z4.string(), active: z4.boolean(), createdAt: isoDate(),
}));
export const V1AuditEvent = res('AuditEvent', z4.object({
  id: z4.string(), action: z4.string(), userId: z4.string().nullable(), userEmail: z4.string().nullable(),
  resourceType: z4.string().nullable(), resourceId: z4.string().nullable(), metadata: z4.record(z4.string(), z4.unknown()),
  ip: z4.string().nullable(), createdAt: isoDate(),
}));
export const V1AuditPage = res('AuditPage', z4.object({ data: z4.array(V1AuditEvent), nextCursor: z4.string().nullable() }));
export const V1AuditRange = res('AuditRange', z4.object({ earliest: isoDate().nullable(), latest: isoDate().nullable(), count: z4.number().int() }));
export const V1IntakeComment = res('IntakeComment', z4.object({
  id: z4.string(), authorName: z4.string(), fromRequester: z4.boolean(), internal: z4.boolean(), body: z4.string(), createdAt: isoDate(),
}));

// Requests
const ContextV1 = req('QueryContext', z4.object({
  sources: z4.array(z4.enum(KNOWLEDGE_SOURCE_IDS)).max(5).default([]),
  projectIds: z4.array(uuid4()).max(2).default([]),
  fileIds: z4.array(uuid4()).max(200).default([]),
}), 'What Assist / agents may search: knowledge sources, Vault projects and files.');
export const V1CreateProject = req('CreateProjectRequest', z4.object({ name: z4.string().trim().min(1).max(200), description: z4.string().max(2000).optional() }));
export const V1CreateThread = req('CreateThreadRequest', z4.object({ title: z4.string().max(200).optional() }));
export const V1Ask = req('AskRequest', z4.object({
  content: z4.string().min(1).max(100_000),
  context: ContextV1.optional(),
  mode: z4.enum(['auto', 'answer', 'draft', 'plan']).default('auto'),
  modelTier: z4.enum(MODEL_TIERS).optional(),
  /** Stream Server-Sent Events instead of waiting for the full answer. */
  stream: z4.boolean().default(false),
}));
export const V1GridColumnInput = req('GridColumnInput', z4.object({
  title: z4.string().min(1).max(120), prompt: z4.string().min(1).max(4000), type: z4.enum(GRID_COLUMN_TYPES), options: z4.array(z4.string()).optional(),
}));
export const V1CreateGrid = req('CreateGridRequest', z4.object({
  projectId: uuid4(), name: z4.string().min(1).max(200),
  fileIds: z4.array(uuid4()).optional(),
  columns: z4.array(V1GridColumnInput).min(1).max(50).optional(),
}));
export const V1RunReview = req('RunReviewRequest', z4.object({
  playbookId: uuid4().optional(), findingIds: z4.array(uuid4()).max(200).optional(),
}));
export const V1CreateIntake = req('CreateIntakeRequest', z4.object({
  typeId: uuid4(), title: z4.string().trim().min(1).max(200), description: z4.string().max(10_000).default(''),
  answers: z4.record(z4.string(), z4.unknown()).default({}),
}));
export const V1CreateResearch = req('CreateResearchRunRequest', z4.object({
  question: z4.string().trim().min(3).max(4000),
  jurisdictions: z4.array(z4.string().min(1).max(40)).max(10).default([]),
  sources: z4.array(z4.enum(KNOWLEDGE_SOURCE_IDS)).default([]),
  projectIds: z4.array(uuid4()).max(20).default([]),
}));
export const V1CreateAgentRun = req('CreateAgentRunRequest', z4.object({
  task: z4.string().min(1).max(20_000),
  context: ContextV1.optional(),
  workflowId: uuid4().optional(),
}));
export const V1ApproveAgentRun = req('ApproveAgentRunRequest', z4.object({
  /** Edited plan; omit to approve the proposed plan as is. */
  steps: z4.array(z4.object({ id: z4.string(), title: z4.string(), detail: z4.string().optional(), kind: z4.string() })).min(1).optional(),
}));

export const V1RunGrid = req('RunGridRequest', z4.object({
  /** Cells to (re)run; omit to run every pending and previously failed cell. */
  cellIds: z4.array(uuid4()).max(500).optional(),
}));
export const V1RunCustomAgent = req('RunCustomAgentRequest', z4.object({
  task: z4.string().max(20_000).default(''),
  inputs: z4.record(z4.string(), z4.union([z4.string().max(5000), z4.boolean()])).default({}),
  context: ContextV1.optional(),
}));
export const V1RunWorkflow = req('RunWorkflowRequest', z4.object({
  inputs: z4.record(z4.string(), z4.string()).default({}),
  fileIds: z4.array(uuid4()).max(200).default([]),
  projectId: uuid4().optional(),
}));
export const V1ReviewWithPlaybook = req('PlaybookReviewRequest', z4.object({ contractId: uuid4() }));
// Phase 11 — B3
export const V1SearchProject = req('SearchProjectRequest', z4.object({
  query: z4.string().trim().min(1).max(500),
  limit: z4.number().int().min(1).max(50).default(10),
}));
export const V1AddProjectMember = req('AddProjectMemberRequest', z4.object({
  principalType: z4.enum(['user', 'group', 'workspace']).default('user'),
  /** principalType user: the member's email, or their id in principalId. */
  email: z4.string().email().optional(),
  principalId: uuid4().optional(),
  permission: z4.enum(['view', 'edit']).default('view'),
}).refine((v) => v.principalType === 'workspace' || !!v.principalId || (v.principalType === 'user' && !!v.email), { message: 'Give principalId (or email for a user)' }));
export const V1UpsertClientMatter = req('UpsertClientMatterRequest', z4.object({
  clientNumber: z4.string().trim().min(1).max(60), matterNumber: z4.string().trim().min(1).max(60),
  clientName: z4.string().trim().max(200).optional(), matterName: z4.string().trim().max(200).optional(), active: z4.boolean().optional(),
}), 'Matched on clientNumber + matterNumber: updates the existing entry or creates a new one.');
export const V1UpdateIntake = req('UpdateIntakeRequest', z4.object({
  status: z4.enum(INTAKE_REQUEST_STATUSES).optional(), priority: z4.enum(INTAKE_PRIORITIES).optional(),
  assigneeId: uuid4().nullable().optional(), dueAt: z4.string().datetime().nullable().optional(),
}));
export const V1CreateIntakeComment = req('CreateIntakeCommentRequest', z4.object({
  body: z4.string().trim().min(1).max(10_000), internal: z4.boolean().default(false),
}));

export type V1ErrorBody = z4.infer<typeof V1Error>;
export type V1MeDTO = z4.infer<typeof V1Me>;
export type V1CitationDTO = z4.infer<typeof V1Citation>;
export type V1ProjectDTO = z4.infer<typeof V1Project>;
export type V1FileDTO = z4.infer<typeof V1File>;
export type V1FileTextDTO = z4.infer<typeof V1FileText>;
export type V1MessageDTO = z4.infer<typeof V1Message>;
export type V1ThreadDTO = z4.infer<typeof V1Thread>;
export type V1AssistAnswerDTO = z4.infer<typeof V1AssistAnswer>;
export type V1GridDTO = z4.infer<typeof V1Grid>;
export type V1GridSummaryDTO = z4.infer<typeof V1GridSummary>;
export type V1ContractDTO = z4.infer<typeof V1Contract>;
export type V1ContractSummaryDTO = z4.infer<typeof V1ContractSummary>;
export type V1ContractFindingDTO = z4.infer<typeof V1ContractFinding>;
export type V1IntakeTypeDTO = z4.infer<typeof V1IntakeType>;
export type V1IntakeRequestDTO = z4.infer<typeof V1IntakeRequest>;
export type V1ResearchRunDTO = z4.infer<typeof V1ResearchRun>;
export type V1AgentRunDTO = z4.infer<typeof V1AgentRun>;
export type V1PlanStepDTO = z4.infer<typeof V1PlanStep>;
export type V1DocumentDTO = z4.infer<typeof V1Document>;
export type V1GridCellDTO = z4.infer<typeof V1GridCell>;
export type V1GridRowDTO = z4.infer<typeof V1GridRow>;
export type V1CustomAgentDTO = z4.infer<typeof V1CustomAgent>;
export type V1WorkflowDTO = z4.infer<typeof V1Workflow>;
export type V1PlaybookDTO = z4.infer<typeof V1Playbook>;
export type V1UsageDTO = z4.infer<typeof V1Usage>;
export type V1QueryHistoryItemDTO = z4.infer<typeof V1QueryHistoryItem>;
export type V1EventDTO = z4.infer<typeof V1Event>;
export type V1EventPageDTO = z4.infer<typeof V1EventPage>;
export type V1SearchHitDTO = z4.infer<typeof V1SearchHit>;
export type V1ProjectMemberDTO = z4.infer<typeof V1ProjectMember>;
export type V1ClientMatterDTO = z4.infer<typeof V1ClientMatter>;
export type V1AuditEventDTO = z4.infer<typeof V1AuditEvent>;
export type V1AuditPageDTO = z4.infer<typeof V1AuditPage>;
export type V1AuditRangeDTO = z4.infer<typeof V1AuditRange>;
export type V1IntakeCommentDTO = z4.infer<typeof V1IntakeComment>;

/** Server-Sent Events of `POST /v1/threads/{id}/messages` with `stream: true` (each `data:` line is one JSON event). */
export type V1StreamEvent =
  | { type: 'message.start'; messageId: string }
  | { type: 'status'; label: string }
  | { type: 'text.delta'; text: string }
  | { type: 'citation'; citation: V1CitationDTO }
  | { type: 'message.done'; message: V1MessageDTO }
  | { type: 'error'; error: { type: V1ErrorType; message: string } };

// ───────────────────────── 3. Route table + OpenAPI ─────────────────────────

export interface V1Route {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  /** OpenAPI path under /api, e.g. `/v1/projects/{id}`. */
  path: string;
  operationId: string;
  tag: string;
  summary: string;
  description?: string;
  /** Required scope; null = any valid key. */
  scope: ApiScope | null;
  /** Request component id (JSON body). */
  body?: string;
  /** multipart/form-data body: field name → description; `files` is the binary field. */
  multipart?: Record<string, string>;
  query?: { name: string; description: string; type?: 'string' | 'integer' | 'boolean'; required?: boolean }[];
  /** Response: a component id, `list:<id>` (a `{data: [...]}` envelope), or null (no body). */
  response: string | null;
  status?: number;
  /** Also answers with text/event-stream when `stream: true`. */
  sse?: boolean;
  /** Binary download: the response content types (no JSON body). */
  download?: string[];
}

const r = (x: V1Route): V1Route => x;
export const V1_ROUTES: V1Route[] = [
  r({ method: 'get', path: '/v1/me', operationId: 'getMe', tag: 'Account', summary: 'The key, its user and workspace', scope: null, response: 'Me' }),

  r({ method: 'get', path: '/v1/projects', operationId: 'listProjects', tag: 'Projects', summary: 'List projects you can access', scope: 'files:read', response: 'list:Project' }),
  r({ method: 'post', path: '/v1/projects', operationId: 'createProject', tag: 'Projects', summary: 'Create a project', scope: 'files:write', body: 'CreateProjectRequest', response: 'Project', status: 201 }),
  r({ method: 'get', path: '/v1/projects/{id}', operationId: 'getProject', tag: 'Projects', summary: 'Get a project', scope: 'files:read', response: 'Project' }),
  r({
    method: 'get', path: '/v1/projects/{id}/files', operationId: 'listFiles', tag: 'Files', summary: 'List a project\'s files', scope: 'files:read', response: 'list:File',
    query: [{ name: 'q', description: 'Filter by file name' }],
  }),
  r({
    method: 'post', path: '/v1/projects/{id}/files', operationId: 'uploadFiles', tag: 'Files', summary: 'Upload files (ingested in the background)',
    description: 'multipart/form-data with one or more `files` parts. Each file is processed asynchronously; poll `GET /v1/files/{id}` or subscribe to the `file.ready` webhook.',
    scope: 'files:write', multipart: { files: 'One or more files' }, response: 'list:File', status: 201,
  }),
  r({ method: 'get', path: '/v1/files/{id}', operationId: 'getFile', tag: 'Files', summary: 'Get a file', scope: 'files:read', response: 'File' }),
  // Phase 11 — B3: Vault search, deletes and members
  r({
    method: 'post', path: '/v1/projects/{id}/search', operationId: 'searchProject', tag: 'Projects', summary: 'Semantic search over a project\'s files',
    description: 'Hybrid (semantic + keyword) search over the ready files of one project you can read. Returns the best matching passages.',
    scope: 'files:read', body: 'SearchProjectRequest', response: 'list:SearchHit',
  }),
  r({ method: 'delete', path: '/v1/projects/{id}', operationId: 'deleteProject', tag: 'Projects', summary: 'Delete a project (to the recycle bin)', description: 'Only the project owner. The project and its files can be restored from the recycle bin until it is purged.', scope: 'files:write', response: null, status: 204 }),
  r({ method: 'delete', path: '/v1/files/{id}', operationId: 'deleteFile', tag: 'Files', summary: 'Delete a file', description: 'Project files go to the recycle bin.', scope: 'files:write', response: null, status: 204 }),
  r({ method: 'get', path: '/v1/projects/{id}/members', operationId: 'listProjectMembers', tag: 'Projects', summary: 'People, groups or the workspace a project is shared with', description: 'Requires owner-level access to the project.', scope: 'files:read', response: 'list:ProjectMember' }),
  r({ method: 'post', path: '/v1/projects/{id}/members', operationId: 'addProjectMember', tag: 'Projects', summary: 'Share a project (add or update a member)', scope: 'files:write', body: 'AddProjectMemberRequest', response: 'list:ProjectMember' }),
  r({ method: 'delete', path: '/v1/projects/{id}/members/{principalType}/{principalId}', operationId: 'removeProjectMember', tag: 'Projects', summary: 'Remove a member from a project', scope: 'files:write', response: 'list:ProjectMember' }),
  r({ method: 'get', path: '/v1/files/{id}/text', operationId: 'getFileText', tag: 'Files', summary: 'Extracted text of a ready file', scope: 'files:read', response: 'FileText' }),

  r({ method: 'post', path: '/v1/threads', operationId: 'createThread', tag: 'Assist', summary: 'Create an Assist thread', scope: 'assist', body: 'CreateThreadRequest', response: 'Thread', status: 201 }),
  r({ method: 'get', path: '/v1/threads/{id}', operationId: 'getThread', tag: 'Assist', summary: 'Get a thread with its messages', scope: 'assist', response: 'Thread' }),
  r({
    method: 'post', path: '/v1/threads/{id}/messages', operationId: 'ask', tag: 'Assist', summary: 'Ask a question in a thread',
    description: 'Waits for the full cited answer, or with `stream: true` answers with Server-Sent Events: `message.start`, `status`, `text.delta`, `citation`, then `message.done` (or `error`).',
    scope: 'assist', body: 'AskRequest', response: 'AssistAnswer', sse: true,
  }),

  r({ method: 'get', path: '/v1/projects/{id}/grids', operationId: 'listGrids', tag: 'Grids', summary: 'List a project\'s review grids', scope: 'grids', response: 'list:GridSummary' }),
  r({
    method: 'post', path: '/v1/grids', operationId: 'createGrid', tag: 'Grids', summary: 'Create a review grid',
    description: 'Rows are the project\'s ready files (or `fileIds`); columns are given or proposed by the model. Cells fill in the background.',
    scope: 'grids', body: 'CreateGridRequest', response: 'Grid', status: 201,
  }),
  r({ method: 'get', path: '/v1/grids/{id}', operationId: 'getGrid', tag: 'Grids', summary: 'Get a grid with its cells', scope: 'grids', response: 'Grid' }),

  // Phase 8 — M: review-table rows, run, cells and export
  r({ method: 'get', path: '/v1/grids/{id}/rows', operationId: 'listGridRows', tag: 'Grids', summary: 'Rows of a review grid (one per document)', scope: 'grids', response: 'list:GridRow' }),
  r({
    method: 'get', path: '/v1/grids/{id}/cells', operationId: 'listGridCells', tag: 'Grids', summary: 'Cells of a review grid',
    scope: 'grids', response: 'list:GridCell',
    query: [{ name: 'rowId', description: 'Only this row' }, { name: 'columnId', description: 'Only this column' }, { name: 'status', description: 'Only cells in this status (pending, running, done, error)' }],
  }),
  r({
    method: 'post', path: '/v1/grids/{id}/run', operationId: 'runGrid', tag: 'Grids', summary: 'Run cells (or every pending cell)',
    description: 'Cells fill in the background; poll `GET /v1/grids/{id}` until `running` is false. Verified and locked cells are kept.',
    scope: 'grids', body: 'RunGridRequest', response: 'Grid', status: 202,
  }),
  r({
    method: 'get', path: '/v1/grids/{id}/export', operationId: 'exportGrid', tag: 'Grids', summary: 'Download a grid as CSV or XLSX',
    scope: 'grids', response: null, download: ['text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    query: [{ name: 'format', description: 'csv (default) or xlsx' }, { name: 'snippets', description: '"true" adds the source snippet columns' }],
  }),

  r({
    method: 'get', path: '/v1/contracts', operationId: 'listContracts', tag: 'Contracts', summary: 'List contracts', scope: 'contracts', response: 'list:ContractSummary',
    query: [{ name: 'status', description: 'Contract status' }, { name: 'projectId', description: 'Project id' }, { name: 'matterId', description: 'Matter id' }],
  }),
  r({
    method: 'post', path: '/v1/contracts', operationId: 'createContract', tag: 'Contracts', summary: 'Upload a contract',
    scope: 'contracts', response: 'Contract', status: 201,
    multipart: {
      files: 'The contract file (exactly one)', title: 'Title (optional)', playbookId: 'Playbook id (optional)', projectId: 'Project id (optional)',
      matterId: 'Matter id (optional)', autoReview: '"true" to start the review once the file is ingested',
    },
  }),
  r({ method: 'get', path: '/v1/contracts/{id}', operationId: 'getContract', tag: 'Contracts', summary: 'Get a contract with its findings', scope: 'contracts', response: 'Contract' }),
  r({ method: 'post', path: '/v1/contracts/{id}/review', operationId: 'reviewContract', tag: 'Contracts', summary: 'Run (or re-run) the playbook review', scope: 'contracts', body: 'RunReviewRequest', response: 'ReviewStarted', status: 202 }),
  r({ method: 'get', path: '/v1/contracts/{id}/findings', operationId: 'listContractFindings', tag: 'Contracts', summary: 'Findings of the current version', scope: 'contracts', response: 'list:ContractFinding' }),

  r({ method: 'get', path: '/v1/intake/types', operationId: 'listIntakeTypes', tag: 'Intake', summary: 'Active request types and their fields', scope: 'intake', response: 'list:IntakeRequestType' }),
  r({ method: 'get', path: '/v1/intake/requests', operationId: 'listIntakeRequests', tag: 'Intake', summary: 'List intake requests you can see', scope: 'intake', response: 'list:IntakeRequest' }),
  r({ method: 'post', path: '/v1/intake/requests', operationId: 'createIntakeRequest', tag: 'Intake', summary: 'Submit an intake request', scope: 'intake', body: 'CreateIntakeRequest', response: 'IntakeSubmitted', status: 201 }),
  r({ method: 'get', path: '/v1/intake/requests/{id}', operationId: 'getIntakeRequest', tag: 'Intake', summary: 'Get an intake request', scope: 'intake', response: 'IntakeRequest' }),
  // Phase 11 — B3
  r({ method: 'patch', path: '/v1/intake/requests/{id}', operationId: 'updateIntakeRequest', tag: 'Intake', summary: 'Update status, priority, assignee or due date', description: 'Intake team members only. Resolve a request in the web app (it needs a resolution).', scope: 'intake', body: 'UpdateIntakeRequest', response: 'IntakeRequest' }),
  r({ method: 'get', path: '/v1/intake/requests/{id}/comments', operationId: 'listIntakeComments', tag: 'Intake', summary: 'Comments on a request (internal notes for the team only)', scope: 'intake', response: 'list:IntakeComment' }),
  r({ method: 'post', path: '/v1/intake/requests/{id}/comments', operationId: 'createIntakeComment', tag: 'Intake', summary: 'Comment on a request', description: '`internal: true` posts a team-only note.', scope: 'intake', body: 'CreateIntakeCommentRequest', response: 'IntakeComment', status: 201 }),
  r({ method: 'get', path: '/v1/client-matters', operationId: 'listClientMatters', tag: 'Client matters', summary: 'List client-matter numbers', scope: 'client_matters', response: 'list:ClientMatter', query: [{ name: 'q', description: 'Filter by number or name' }] }),
  r({ method: 'put', path: '/v1/client-matters', operationId: 'upsertClientMatter', tag: 'Client matters', summary: 'Create or update a client matter (matched on the two numbers)', description: 'Answers 201 when created, 200 when updated. Requires a key created by a workspace owner or admin.', scope: 'client_matters', body: 'UpsertClientMatterRequest', response: 'ClientMatter' }),
  r({ method: 'delete', path: '/v1/client-matters/{id}', operationId: 'deleteClientMatter', tag: 'Client matters', summary: 'Delete a client matter (its tags go too)', scope: 'client_matters', response: null, status: 204 }),
  r({
    method: 'get', path: '/v1/audit/events', operationId: 'queryAuditLog', tag: 'Audit', summary: 'Query the audit log (newest first)',
    description: 'Sensitive export: needs a key created by a workspace owner or admin whose role holds the sensitive-exports capability, and the key itself must have the capability (Settings → API keys). The data is not filtered by ethical walls or client-matter boundaries. Pass `nextCursor` as `cursor` to page.',
    scope: 'audit:read', response: 'AuditPage',
    query: [
      { name: 'action', description: 'Exact action, or a prefix ending in "." (e.g. "project.")' },
      { name: 'userId', description: 'Only events by this user' },
      { name: 'resourceType', description: 'Only this resource type' },
      { name: 'resourceId', description: 'Only this resource id' },
      { name: 'from', description: 'ISO time: events at or after' },
      { name: 'to', description: 'ISO time: events before' },
      { name: 'cursor', description: 'From a previous page' },
      { name: 'limit', description: '1–200 (default 50)', type: 'integer' },
    ],
  }),
  r({ method: 'get', path: '/v1/audit/range', operationId: 'getAuditRange', tag: 'Audit', summary: 'Earliest and latest audit event times', description: 'Same capability rules as the audit-log query.', scope: 'audit:read', response: 'AuditRange' }),

  r({ method: 'get', path: '/v1/research/runs', operationId: 'listResearchRuns', tag: 'Research', summary: 'List your research runs', scope: 'research', response: 'list:ResearchRun' }),
  r({
    method: 'post', path: '/v1/research/runs', operationId: 'createResearchRun', tag: 'Research', summary: 'Start a research run',
    description: 'The run plans first (`awaiting_approval`); approve it with `/approve` once `status` is `awaiting_approval`. Subscribe to `research.run_completed`.',
    scope: 'research', body: 'CreateResearchRunRequest', response: 'ResearchRun', status: 201,
  }),
  r({ method: 'get', path: '/v1/research/runs/{id}', operationId: 'getResearchRun', tag: 'Research', summary: 'Get a research run (report and citations when done)', scope: 'research', response: 'ResearchRun' }),
  r({ method: 'post', path: '/v1/research/runs/{id}/approve', operationId: 'approveResearchRun', tag: 'Research', summary: 'Approve the proposed plan', scope: 'research', response: 'ResearchRun' }),

  r({ method: 'get', path: '/v1/agents/runs', operationId: 'listAgentRuns', tag: 'Agents', summary: 'List your agent runs', scope: 'agents', response: 'list:AgentRun' }),
  r({ method: 'post', path: '/v1/agents/runs', operationId: 'createAgentRun', tag: 'Agents', summary: 'Start an agent run (plans first)', scope: 'agents', body: 'CreateAgentRunRequest', response: 'AgentRun', status: 201 }),
  r({ method: 'get', path: '/v1/agents/runs/{id}', operationId: 'getAgentRun', tag: 'Agents', summary: 'Get an agent run', scope: 'agents', response: 'AgentRun' }),
  r({ method: 'post', path: '/v1/agents/runs/{id}/approve', operationId: 'approveAgentRun', tag: 'Agents', summary: 'Approve the plan (optionally edited)', scope: 'agents', body: 'ApproveAgentRunRequest', response: 'AgentRun', status: 202 }),
  r({ method: 'post', path: '/v1/agents/runs/{id}/cancel', operationId: 'cancelAgentRun', tag: 'Agents', summary: 'Cancel a run', scope: 'agents', response: 'AgentRun', status: 202 }),

  // Phase 8 — M: custom-agent and workflow runs
  r({ method: 'get', path: '/v1/agents/custom', operationId: 'listCustomAgents', tag: 'Agents', summary: 'Custom agents you can run', scope: 'agents', response: 'list:CustomAgent' }),
  r({
    method: 'post', path: '/v1/agents/custom/{id}/runs', operationId: 'runCustomAgent', tag: 'Agents', summary: 'Start a run of a custom agent (plans first)',
    description: 'The run awaits plan approval like every agent run: continue with `POST /v1/agents/runs/{id}/approve`.',
    scope: 'agents', body: 'RunCustomAgentRequest', response: 'AgentRun', status: 201,
  }),
  r({ method: 'get', path: '/v1/workflows', operationId: 'listWorkflows', tag: 'Agents', summary: 'Workflows you can run', scope: 'agents', response: 'list:Workflow' }),
  r({
    method: 'post', path: '/v1/workflows/{id}/runs', operationId: 'runWorkflow', tag: 'Agents', summary: 'Start a run of a workflow',
    scope: 'agents', body: 'RunWorkflowRequest', response: 'AgentRun', status: 201,
  }),

  // Phase 8 — M: playbooks, usage and query history
  r({ method: 'get', path: '/v1/playbooks', operationId: 'listPlaybooks', tag: 'Contracts', summary: 'Playbooks you can use', scope: 'contracts', response: 'list:Playbook' }),
  r({
    method: 'post', path: '/v1/playbooks/{id}/review', operationId: 'reviewWithPlaybook', tag: 'Contracts', summary: 'Review a contract against a playbook',
    description: 'Same as `POST /v1/contracts/{id}/review` with this playbook.',
    scope: 'contracts', body: 'PlaybookReviewRequest', response: 'ReviewStarted', status: 202,
  }),
  r({
    method: 'get', path: '/v1/usage', operationId: 'getUsage', tag: 'Usage', summary: 'Workspace usage and cost, with a roll-up by matter',
    description: 'Requires a key created by a workspace owner or admin.', scope: 'usage:read', response: 'Usage',
    query: [{ name: 'days', description: '1–365 (default 30)', type: 'integer' }],
  }),
  // Phase 11 — B1
  r({ method: 'get', path: '/v1/billing/subscription', operationId: 'getBillingSubscription', tag: 'Billing', summary: 'The plan, seats, credits and access state', description: 'Requires a key created by a workspace owner or admin.', scope: 'billing:read', response: 'BillingSubscription' }),
  r({ method: 'get', path: '/v1/billing/invoices', operationId: 'listBillingInvoices', tag: 'Billing', summary: 'Invoices, newest first', description: 'Requires a key created by a workspace owner or admin.', scope: 'billing:read', response: 'list:BillingInvoice' }),
  r({
    method: 'get', path: '/v1/query-history', operationId: 'listQueryHistory', tag: 'Usage', summary: 'Your Assist questions, newest first',
    description: 'Only the key owner\'s own questions. Pass the last item\'s `createdAt` as `before` to page.', scope: 'history:read', response: 'list:QueryHistoryItem',
    query: [{ name: 'limit', description: '1–100 (default 50)', type: 'integer' }, { name: 'before', description: 'ISO time: only older questions' }],
  }),

  r({
    method: 'get', path: '/v1/documents', operationId: 'listDocuments', tag: 'Documents', summary: 'List documents you can access', scope: 'documents:read', response: 'list:Document',
    query: [{ name: 'projectId', description: 'Project id' }, { name: 'matterId', description: 'Matter id' }],
  }),
  r({ method: 'get', path: '/v1/documents/{id}', operationId: 'getDocument', tag: 'Documents', summary: 'Get a document (with its plain text)', scope: 'documents:read', response: 'Document' }),

  r({
    method: 'get', path: '/v1/events', operationId: 'listEvents', tag: 'Events', summary: 'Workspace events since a cursor (oldest first)',
    description: 'Pass the previous page\'s `nextCursor` as `after` to continue. It is unchanged when the page is empty: you are up to date, poll again later. Without `after`, listing starts at the oldest retained event. Requires a key created by a workspace owner or admin.',
    scope: 'events:read', response: 'EventPage',
    query: [
      { name: 'after', description: 'Cursor from a previous page' },
      { name: 'types', description: 'Comma-separated event types' },
      { name: 'limit', description: '1–200 (default 50)', type: 'integer' },
    ],
  }),
];

type Json = Record<string, unknown>;
const SAFE = 9007199254740991;
/** Strip generator noise: $schema/$id, safe-integer bounds, `additionalProperties: false` on responses. */
function tidy(node: unknown, responses: boolean): unknown {
  if (Array.isArray(node)) return node.map((n) => tidy(n, responses));
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node as Json)) {
    if (k === '$schema' || k === '$id') continue;
    if ((k === 'minimum' && v === -SAFE) || (k === 'maximum' && v === SAFE)) continue;
    if (k === 'additionalProperties' && v === false && responses) continue;
    if (k === 'pattern' && typeof v === 'string' && v.length > 120) continue; // date-time regexes
    out[k] = tidy(v, responses);
  }
  return out;
}

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
const ERR_RESPONSES: Record<string, string> = {
  400: 'Invalid request', 401: 'Missing, invalid, revoked or expired API key', 403: 'Missing scope or not permitted',
  404: 'Not found', 429: 'Rate limit exceeded (see Retry-After)',
};

/** The OpenAPI 3.1 document of /api/v1, generated from the zod schemas above. */
export function buildOpenApiDocument(opts: { serverUrl?: string; version?: string } = {}): Json {
  const out = (z4.toJSONSchema(v1Responses, { uri: (id) => `#/components/schemas/${id}`, io: 'output', unrepresentable: 'any' }) as { schemas: Json }).schemas;
  const inp = (z4.toJSONSchema(v1Requests, { uri: (id) => `#/components/schemas/${id}`, io: 'input', unrepresentable: 'any' }) as { schemas: Json }).schemas;
  const schemas: Json = {};
  for (const [k, v] of Object.entries(out)) schemas[k] = tidy(v, true);
  for (const [k, v] of Object.entries(inp)) schemas[k] = tidy(v, false);

  const rateHeaders = {
    // Phase 11 — B3: standard headers for the tightest limit that applies (the endpoint category per workspace, or the key).
    'RateLimit-Limit': { description: 'Requests allowed in the current window for the tightest applicable limit', schema: { type: 'integer' } },
    'RateLimit-Remaining': { description: 'Requests left in the current window', schema: { type: 'integer' } },
    'RateLimit-Reset': { description: 'Seconds until the window resets', schema: { type: 'integer' } },
    'RateLimit-Policy': { description: 'The limits that apply, e.g. "120;w=60, 80;w=60"', schema: { type: 'string' } },
    'X-RateLimit-Limit': { description: 'Requests allowed per minute for this key', schema: { type: 'integer' } },
    'X-RateLimit-Remaining': { description: 'Requests left in the current window', schema: { type: 'integer' } },
    'X-RateLimit-Reset': { description: 'Unix time (seconds) when the window resets', schema: { type: 'integer' } },
  };
  const paths: Json = {};
  for (const rt of V1_ROUTES) {
    const params: Json[] = [];
    for (const m of rt.path.matchAll(/\{(\w+)\}/g)) params.push({ name: m[1], in: 'path', required: true, schema: /id$/i.test(m[1]!) ? { type: 'string', format: 'uuid' } : { type: 'string' } });
    for (const q of rt.query ?? []) params.push({ name: q.name, in: 'query', required: !!q.required, description: q.description, schema: { type: q.type ?? 'string' } });
    const status = String(rt.status ?? 200);
    let content: Json | undefined;
    if (rt.response?.startsWith('list:')) {
      content = { 'application/json': { schema: { type: 'object', required: ['data'], properties: { data: { type: 'array', items: ref(rt.response.slice(5)) } } } } };
    } else if (rt.response) {
      content = { 'application/json': { schema: ref(rt.response) } };
    }
    if (rt.download) content = Object.fromEntries(rt.download.map((ct) => [ct, { schema: { type: 'string', format: 'binary' } }]));
    if (rt.sse && content) {
      content['text/event-stream'] = { schema: { type: 'string', description: 'Server-Sent Events; each `data:` line is a JSON event (see the operation description).' } };
    }
    const responses: Json = { [status]: { description: 'OK', headers: rateHeaders, ...(content ? { content } : {}) } };
    for (const [code, description] of Object.entries(ERR_RESPONSES)) {
      responses[code] = { description, content: { 'application/json': { schema: ref('Error') } } };
    }
    const op: Json = {
      operationId: rt.operationId, tags: [rt.tag], summary: rt.summary,
      description: [rt.description, rt.scope ? `Scope: \`${rt.scope}\`.` : 'Any valid key.'].filter(Boolean).join('\n\n'),
      'x-scope': rt.scope,
      ...(params.length ? { parameters: params } : {}),
      responses,
    };
    if (rt.body) op.requestBody = { required: true, content: { 'application/json': { schema: ref(rt.body) } } };
    if (rt.multipart) {
      const properties: Json = {};
      for (const [name, description] of Object.entries(rt.multipart)) {
        properties[name] = name === 'files'
          ? { type: 'array', items: { type: 'string', format: 'binary' }, description }
          : { type: 'string', description };
      }
      op.requestBody = { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['files'], properties } } } };
    }
    paths[rt.path] = { ...((paths[rt.path] as Json) ?? {}), [rt.method]: op };
  }

  const webhooks: Json = {};
  for (const t of [...DOMAIN_EVENT_TYPES, WEBHOOK_TEST_EVENT]) {
    webhooks[t] = {
      post: {
        summary: `${t} event`,
        description: 'Signed per Standard Webhooks: `webhook-id`, `webhook-timestamp` (Unix seconds) and `webhook-signature` (`v1,<base64 HMAC-SHA256 of "id.timestamp.body">`, keyed with the base64-decoded part of the `whsec_` secret; space-separated when two secrets are valid during a rotation). Respond 2xx within 15 s; failures are retried with exponential backoff for about 24 hours.',
        requestBody: { content: { 'application/json': { schema: ref('Event') } } },
        responses: { 200: { description: 'Accepted' } },
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Edura Legal API',
      version: opts.version ?? '1.0.0',
      description: 'Programmatic access to Edura Legal. Authenticate with `Authorization: Bearer edk_live_…` (create keys in Settings → API keys). A key acts as the member who created it: the same access rules, ethical walls, DLP policy and usage limits apply. Errors always look like `{"error":{"type":"…","message":"…"}}`.',
    },
    servers: [{ url: opts.serverUrl ?? '/api' }],
    security: [{ bearerAuth: [] }],
    tags: [...new Set(V1_ROUTES.map((x) => x.tag))].map((name) => ({ name })),
    paths,
    webhooks,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'edk_live_<prefix>_<secret>' } },
      schemas,
    },
  };
}
