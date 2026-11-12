// Phase 2 — owned by the Connectors agent. Zod request schemas + response DTOs for Connectors (MCP) and
// scheduled agents, plus the pure tool-naming helpers shared by the API, the AI package and the web.
import { z } from 'zod';
import type { AgentRunStatus } from '../enums.js';
import { ContextSchema, type QueryContext } from '../api.js';

// ───────────────────────── Connectors ─────────────────────────

/** Results returned to the model are capped at this many characters. */
export const CONNECTOR_RESULT_MAX_CHARS = 20_000;
/** Each tool call (connect + call) is aborted after this long. */
export const CONNECTOR_CALL_TIMEOUT_MS = 30_000;

const connectorUrl = z.string().trim().min(1).max(2000).url();
/** Authorization header value, e.g. "Bearer abc". Write-only: never returned by the API. */
const authValue = z.string().trim().min(1).max(4000).refine((v) => !/[\r\n]/.test(v), 'Must be a single line');

export const CreateConnectorSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: connectorUrl,
  authorization: authValue.optional(),
  enabled: z.boolean().default(true),
});
export type CreateConnectorInput = z.infer<typeof CreateConnectorSchema>;

export const UpdateConnectorSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  url: connectorUrl.optional(),
  /** A string replaces the stored value, `null` removes it, omitted keeps it. */
  authorization: authValue.nullable().optional(),
  enabled: z.boolean().optional(),
  allowedTools: z.array(z.string().min(1).max(200)).max(200).optional(),
  /** Must be a subset of allowedTools (the API drops any extra names). */
  confirmTools: z.array(z.string().min(1).max(200)).max(200).optional(),
});
export type UpdateConnectorInput = z.infer<typeof UpdateConnectorSchema>;

export interface ConnectorToolDTO {
  name: string;
  description: string;
  inputSchema: Record<string, unknown> | null;
  allowed: boolean;
  requiresConfirmation: boolean;
  /** The name the model sees: mcp__<slug>__<tool>. */
  exposedName: string;
  // Phase 8 — S: description pinning. `blocked`: allowed, but its description changed since approval (not offered to the model).
  approved?: boolean;
  blocked?: boolean;
}

export interface ConnectorDTO {
  id: string;
  name: string;
  slug: string;
  url: string;
  enabled: boolean;
  /** True when an Authorization value is stored (the value itself is never returned). */
  hasAuth: boolean;
  allowedTools: string[];
  confirmTools: string[];
  tools: ConnectorToolDTO[];
  lastError: string | null;
  lastTestedAt: string | null;
  /** Phase 8 — S: groups that may use this connector (empty = everyone in the workspace). */
  groupIds?: string[];
  /** Phase 8 — S: allowed tools blocked because their description changed since an admin approved it. */
  blockedTools?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ConnectorTestResultDTO {
  ok: boolean;
  error: string | null;
  durationMs: number;
  connector: ConnectorDTO;
}

/** What non-admins see: enabled connectors and their allowed tools. */
export interface ConnectorAvailableDTO {
  id: string;
  name: string;
  slug: string;
  tools: { name: string; exposedName: string; description: string; requiresConfirmation: boolean }[];
}

/** FNV-1a 32-bit, base36. Deterministic in every runtime (no node:crypto). */
function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0').slice(0, 6);
}

function sanitizePart(s: string): string {
  return s.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^[_-]+|[_-]+$/g, '');
}

/** URL-safe short slug for a connector name (letters, digits, hyphen; ≤ 20 chars). Never contains "__". */
export function connectorSlug(name: string, id: string): string {
  const base = sanitizePart(name.toLowerCase()).replace(/_/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/, '');
  return base || `c${id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toLowerCase()}`;
}

export const CONNECTOR_TOOL_PREFIX = 'mcp__';
const MAX_TOOL_NAME = 64;

/**
 * Model-facing tool name `mcp__<slug>__<tool>`, valid for the Claude API: [A-Za-z0-9_-], ≤ 64 chars.
 * When the tool name had to be changed (invalid characters or too long), a short hash of the original
 * is appended so two different tools never collide.
 */
export function connectorExposedToolName(slug: string, tool: string): string {
  const s = sanitizePart(slug).replace(/_/g, '-') || 'connector';
  let t = sanitizePart(tool) || 'tool';
  const head = `${CONNECTOR_TOOL_PREFIX}${s}__`;
  const changed = t !== tool;
  const room = MAX_TOOL_NAME - head.length;
  if (changed || t.length > room) {
    const suffix = '_' + shortHash(tool);
    t = t.slice(0, Math.max(1, room - suffix.length)) + suffix;
  }
  return (head + t).slice(0, MAX_TOOL_NAME);
}

/** "Allow" (or yes/approve/ok) ⇒ true. Anything else is a denial. */
export function isConnectorAllowAnswer(answer: string): boolean {
  return /^\s*(allow|allowed|yes|y|approve|approved|ok|okay|confirm|confirmed)\b/i.test(answer);
}

// ───────────────────────── Scheduled agents ─────────────────────────

const cronField = z.string().trim().min(9).max(120)
  .refine((v) => v.split(/\s+/).length === 5, 'Use a 5-field cron expression (minute hour day month weekday)');
const timezoneField = z.string().trim().min(1).max(64)
  .refine((tz) => {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
  }, 'Unknown time zone');

export const CreateAgentScheduleSchema = z.object({
  name: z.string().trim().min(1).max(200),
  task: z.string().trim().min(1).max(20_000),
  context: ContextSchema.default({ sources: [], projectIds: [], fileIds: [] }),
  workflowId: z.string().uuid().nullable().optional(),
  /** Workflow inputs (when workflowId is set). */
  inputs: z.record(z.string(), z.string()).default({}),
  cron: cronField,
  timezone: timezoneField.default('UTC'),
  autoApprove: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type CreateAgentScheduleInput = z.infer<typeof CreateAgentScheduleSchema>;

export const UpdateAgentScheduleSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  task: z.string().trim().min(1).max(20_000).optional(),
  context: ContextSchema.optional(),
  workflowId: z.string().uuid().nullable().optional(),
  inputs: z.record(z.string(), z.string()).optional(),
  cron: cronField.optional(),
  timezone: timezoneField.optional(),
  autoApprove: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export type UpdateAgentScheduleInput = z.infer<typeof UpdateAgentScheduleSchema>;

export interface AgentScheduleDTO {
  id: string;
  userId: string;
  name: string;
  task: string;
  context: QueryContext;
  workflowId: string | null;
  workflowName: string | null;
  inputs: Record<string, string>;
  cron: string;
  timezone: string;
  autoApprove: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunId: string | null;
  lastRunStatus: AgentRunStatus | null;
  createdAt: string;
}

/** Next few run times for a cron expression (editor preview). */
export interface AgentSchedulePreviewDTO { valid: boolean; error: string | null; next: string[] }

export const AGENT_SCHEDULE_PRESETS: { id: string; label: string; cron: string }[] = [
  { id: 'daily-8', label: 'Daily at 8:00', cron: '0 8 * * *' },
  { id: 'weekdays-9', label: 'Weekdays at 9:00', cron: '0 9 * * 1-5' },
  { id: 'weekly-mon', label: 'Weekly on Monday at 9:00', cron: '0 9 * * 1' },
];
