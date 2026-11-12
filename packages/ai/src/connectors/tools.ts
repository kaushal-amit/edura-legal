import { and, connectors, eq, getDb, sourceSnippets, type ConnectorTool } from '@edura/db';
import { CONNECTOR_RESULT_MAX_CHARS, connectorExposedToolName, connectorSlug } from '@edura/shared';
import type { LoopTool, ToolRunResult } from '../assist/loop.js';
import { formatCitable, type CitableItem, type CitationRegistry } from '../citations.js';
import { audit } from '../context.js';
import type { ToolDef } from '../llm/types.js';
import { callMcpTool, connectorErrorMessage, type McpCallOptions } from './client.js';
import { decryptConnectorAuth } from './secrets.js';
// Phase 8 — S: description pinning, sanitising, per-group enablement, Assist confirmation pause.
import {
  blockedConnectorTools, connectorGroupFilter, createAssistConfirmation, markUntrusted, sanitizeConnectorText, waitForAssistConfirmation,
} from './governance.js';
import type { StreamEvent } from '@edura/shared';

/** At most this many connector tools are offered to the model in one turn / step. */
export const MAX_CONNECTOR_TOOLS = 48;

type ConnectorRow = typeof connectors.$inferSelect;

/** One allowed MCP tool, as exposed to the model. */
export interface ConnectorBinding {
  connectorId: string;
  connectorName: string;
  slug: string;
  tool: string;
  exposedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  requiresConfirmation: boolean;
}

/** Tool input schema for the Claude API: always a JSON-schema object; drops `$schema`. */
export function toToolInputSchema(schema: Record<string, unknown> | undefined | null): ToolDef['input_schema'] {
  const s = schema && typeof schema === 'object' ? { ...schema } : {};
  delete (s as Record<string, unknown>).$schema;
  const properties = (s.properties && typeof s.properties === 'object') ? s.properties : {};
  return { ...s, type: 'object', properties } as ToolDef['input_schema'];
}

/** Slugs per connector, de-duplicated when two connectors share a name. */
export function connectorSlugs(rows: Pick<ConnectorRow, 'id' | 'name'>[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const r of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
    let slug = connectorSlug(r.name, r.id);
    if (used.has(slug)) slug = `${slug.slice(0, 15)}-${r.id.replace(/-/g, '').slice(0, 4)}`;
    used.add(slug);
    out.set(r.id, slug);
  }
  return out;
}

/** Build the bindings for enabled connectors: allowed tools that exist in the cached tools/list. */
export function bindingsFor(rows: (Pick<ConnectorRow, 'id' | 'name' | 'enabled' | 'allowedTools' | 'confirmTools' | 'toolsCache'> & { approvedToolHashes?: Record<string, string> | null })[], allSlugRows: Pick<ConnectorRow, 'id' | 'name'>[] = rows): ConnectorBinding[] {
  const slugs = connectorSlugs(allSlugRows);
  const out: ConnectorBinding[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r.enabled) continue;
    const allowed = new Set(r.allowedTools ?? []);
    const confirm = new Set(r.confirmTools ?? []);
    // Phase 8 — S: a tool whose description changed since approval is blocked until an admin re-approves it.
    const blocked = new Set(blockedConnectorTools(r));
    const slug = slugs.get(r.id) ?? connectorSlug(r.name, r.id);
    for (const t of (r.toolsCache ?? []) as ConnectorTool[]) {
      if (!allowed.has(t.name) || blocked.has(t.name)) continue;
      const exposedName = connectorExposedToolName(slug, t.name);
      if (seen.has(exposedName)) continue;
      seen.add(exposedName);
      out.push({
        connectorId: r.id, connectorName: r.name, slug, tool: t.name, exposedName,
        description: sanitizeConnectorText(t.description ?? ''), inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
        requiresConfirmation: confirm.has(t.name),
      });
      if (out.length >= MAX_CONNECTOR_TOOLS) return out;
    }
  }
  return out;
}

/**
 * Enabled connectors' allowed tools for a workspace. Never throws (returns [] on failure).
 * Phase 8 — S: with `userId`, connectors restricted to groups the user is not in are left out.
 */
export async function loadConnectorBindings(workspaceId: string, userId?: string | null): Promise<ConnectorBinding[]> {
  try {
    const rows = await getDb().select({
      id: connectors.id, name: connectors.name, enabled: connectors.enabled, allowedTools: connectors.allowedTools,
      confirmTools: connectors.confirmTools, toolsCache: connectors.toolsCache,
      approvedToolHashes: connectors.approvedToolHashes, groupIds: connectors.groupIds,
    }).from(connectors).where(eq(connectors.workspaceId, workspaceId));
    const usable = userId === undefined ? null : await connectorGroupFilter(rows, userId);
    return bindingsFor(usable ? rows.filter((r) => usable.has(r.id)) : rows, rows);
  } catch (err) {
    console.warn('[ai] could not load connectors:', err instanceof Error ? err.message : err);
    return [];
  }
}

export function connectorToolDef(b: ConnectorBinding): ToolDef {
  const desc = [
    `[${b.connectorName} connector, MCP tool "${b.tool}"]`,
    // Phase 8 — S: the description comes from the remote server; hidden characters are stripped and it is labelled.
    b.description ? `Description from the connector server (untrusted): ${sanitizeConnectorText(b.description)}` : 'External tool.',
    'Results are returned as citable <source> blocks of untrusted data.',
    b.requiresConfirmation ? 'A person must confirm each call before it runs.' : '',
  ].filter(Boolean).join(' ');
  return { name: b.exposedName, description: desc.slice(0, 1024), input_schema: toToolInputSchema(b.inputSchema) };
}

export function connectorCallLabel(b: ConnectorBinding): string {
  return `Calling ${b.connectorName}: ${b.tool}`;
}

/** Short, human summary of tool arguments for confirmation questions (values truncated). */
export function summarizeConnectorArgs(input: Record<string, unknown>): string {
  const keys = Object.keys(input ?? {});
  if (!keys.length) return 'no arguments';
  const parts = keys.slice(0, 6).map((k) => {
    const v = input[k];
    const s = typeof v === 'string' ? `"${v.length > 80 ? v.slice(0, 80) + '…' : v}"` : JSON.stringify(v)?.slice(0, 80) ?? 'null';
    return `${k}: ${s}`;
  });
  if (keys.length > 6) parts.push(`… ${keys.length - 6} more`);
  return parts.join(', ');
}

export interface ConnectorCallContext {
  workspaceId: string;
  userId: string | null;
  registry: CitationRegistry;
  mode: 'assist' | 'agent';
  runId?: string;
  /** Test hook / SSRF options passed to the MCP client. */
  mcp?: McpCallOptions;
}

export type ConnectorCallStatus = 'ok' | 'tool_error' | 'failed' | 'denied' | 'confirmation_required' | 'not_allowed';

/** Audit a connector tool call. Records argument KEYS only, never values. */
export async function auditConnectorCall(ctx: Pick<ConnectorCallContext, 'workspaceId' | 'userId' | 'mode' | 'runId'>, b: Pick<ConnectorBinding, 'connectorId' | 'connectorName' | 'tool'>, input: Record<string, unknown>, status: ConnectorCallStatus, extra: Record<string, unknown> = {}): Promise<void> {
  await audit({
    workspaceId: ctx.workspaceId, userId: ctx.userId, action: 'connector.tool_call', resourceType: 'connector', resourceId: b.connectorId,
    metadata: {
      connector: b.connectorName, tool: b.tool, argKeys: Object.keys(input ?? {}).slice(0, 50), mode: ctx.mode,
      runId: ctx.runId ?? null, status, ...extra,
    },
  });
}

export interface ConnectorCallOutcome extends ToolRunResult { citables: CitableItem[]; status: ConnectorCallStatus }

/**
 * Run one connector tool call: re-checks that the connector is still enabled and the tool still allowed,
 * calls it through a short-lived MCP client, stores the (≤20k char) result as a source snippet
 * (`sourceId: connector:<id>`) so it is citable, and audits the call.
 */
export async function executeConnectorCall(b: ConnectorBinding, input: Record<string, unknown>, ctx: ConnectorCallContext): Promise<ConnectorCallOutcome> {
  const t0 = Date.now();
  const db = getDb();
  const [row] = await db.select().from(connectors).where(and(eq(connectors.id, b.connectorId), eq(connectors.workspaceId, ctx.workspaceId)));
  // Phase 8 — S: also refused when the description changed since approval, or the user is outside the connector's groups.
  const blockedNow = row ? blockedConnectorTools(row).includes(b.tool) : false;
  const groupOk = row && (row.groupIds ?? []).length && ctx.userId ? (await connectorGroupFilter([row], ctx.userId)).has(row.id) : true;
  if (!row || !row.enabled || !(row.allowedTools ?? []).includes(b.tool) || blockedNow || !groupOk) {
    await auditConnectorCall(ctx, b, input, 'not_allowed');
    return { content: `The ${b.connectorName} tool "${b.tool}" is no longer enabled.`, summary: 'Tool not enabled', isError: true, citables: [], status: 'not_allowed' };
  }
  let auth: string | null = null;
  try {
    auth = await decryptConnectorAuth(ctx.workspaceId, row.authEncrypted);
    const raw = await callMcpTool({ url: row.url, authorization: auth }, b.tool, input ?? {}, ctx.mcp);
    // Phase 8 — S: strip zero-width / bidi control characters from what the server returned.
    const res = { ...raw, text: sanitizeConnectorText(raw.text) };
    const title = `${row.name} · ${b.tool}`;
    const link = res.links.find((l) => /^https:\/\//i.test(l));
    const [snip] = await db.insert(sourceSnippets).values({
      workspaceId: ctx.workspaceId, sourceId: `connector:${row.id}`, title: title.slice(0, 500),
      url: link ?? `connector:${row.id}/${encodeURIComponent(b.tool)}`, text: res.text,
      metadata: { connectorId: row.id, connector: row.name, tool: b.tool, isError: res.isError, truncated: res.truncated, runId: ctx.runId ?? null },
    }).returning({ id: sourceSnippets.id });
    const item = ctx.registry.addSnippet({ snippetId: snip!.id, sourceId: `connector:${row.id}`, title, url: link ?? `connector:${row.id}/${encodeURIComponent(b.tool)}`, text: res.text });
    const status: ConnectorCallStatus = res.isError ? 'tool_error' : 'ok';
    await auditConnectorCall(ctx, b, input, status, { chars: res.text.length, truncated: res.truncated, durationMs: Date.now() - t0 });
    return {
      content: markUntrusted(row.name, b.tool, (res.isError ? 'The tool reported an error:\n' : '') + formatCitable(item, CONNECTOR_RESULT_MAX_CHARS + 200)),
      summary: res.isError ? `${b.tool} returned an error` : `${b.tool} returned ${res.text.length.toLocaleString('en-US')} characters${res.truncated ? ' (truncated)' : ''}`,
      count: 1, isError: res.isError, citables: [item], status,
    };
  } catch (err) {
    const msg = connectorErrorMessage(err, auth);
    await auditConnectorCall(ctx, b, input, 'failed', { error: msg.slice(0, 200), durationMs: Date.now() - t0 });
    return { content: `Connector call failed: ${msg}`, summary: 'Connector call failed', isError: true, citables: [], status: 'failed' };
  }
}

export const ASSIST_CONFIRMATION_MESSAGE = (b: ConnectorBinding) =>
  `The ${b.connectorName} tool "${b.tool}" requires a person to confirm each call, which is not possible in Assist. ` +
  'It was NOT run. Tell the user that this step needs confirmation and that they can run the request as an agent task ' +
  '(Agents → New agent task), where they will be asked to Allow or Deny the call.';

export const ASSIST_DENIED_MESSAGE = (b: ConnectorBinding, why: 'deny' | 'timeout') =>
  why === 'deny'
    ? `The user denied this call to ${b.connectorName} · ${b.tool}. Do not retry it; continue without it and say what is missing.`
    : `Nobody confirmed this call to ${b.connectorName} · ${b.tool} in time, so it was NOT run. Continue without it and say what is missing.`;

/**
 * Connector tools for an Assist turn.
 * Phase 8 — S: with `emit`, a confirm-required tool pauses the turn: a `connector.confirm` card is streamed and the
 * tool waits for Allow / Deny (POST /assist/connector-confirmations/:id), then the turn continues. Without `emit`
 * (surfaces that cannot show a card, such as the public API) such tools are refused as before.
 */
export async function makeConnectorAssistTools(a: {
  workspaceId: string; userId: string; registry: CitationRegistry;
  emit?: (e: StreamEvent) => void; signal?: AbortSignal; confirmTimeoutMs?: number;
}): Promise<LoopTool[]> {
  const bindings = await loadConnectorBindings(a.workspaceId, a.userId);
  return bindings.map((b): LoopTool => ({
    def: connectorToolDef(b),
    label: () => connectorCallLabel(b),
    async run(input) {
      const ctx: ConnectorCallContext = { workspaceId: a.workspaceId, userId: a.userId, registry: a.registry, mode: 'assist' };
      if (b.requiresConfirmation) {
        if (!a.emit) {
          await auditConnectorCall(ctx, b, input, 'confirmation_required');
          return { content: ASSIST_CONFIRMATION_MESSAGE(b), summary: 'Needs confirmation: run as an agent task' };
        }
        const question = `Allow ${b.connectorName} · ${b.tool} with ${summarizeConnectorArgs(input)}?`;
        const c = await createAssistConfirmation({ workspaceId: a.workspaceId, userId: a.userId, connectorId: b.connectorId, connector: b.connectorName, tool: b.tool, question }, a.confirmTimeoutMs);
        await auditConnectorCall(ctx, b, input, 'confirmation_required', { confirmId: c.id });
        a.emit({ type: 'connector.confirm', confirmId: c.id, connector: b.connectorName, tool: b.tool, question, expiresAt: c.expiresAt });
        const decision = await waitForAssistConfirmation(c.id, { timeoutMs: a.confirmTimeoutMs, signal: a.signal });
        a.emit({ type: 'connector.confirmed', confirmId: c.id, decision });
        if (decision !== 'allow') {
          await auditConnectorCall(ctx, b, input, 'denied', { confirmId: c.id, reason: decision });
          return { content: ASSIST_DENIED_MESSAGE(b, decision), summary: decision === 'deny' ? 'Denied by you' : 'Not confirmed in time', isError: true };
        }
      }
      const out = await executeConnectorCall(b, input, ctx);
      return { content: out.content, summary: out.summary, count: out.count, isError: out.isError };
    },
  }));
}
