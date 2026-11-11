import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ConnectorTool } from '@edura/db';
import { CONNECTOR_CALL_TIMEOUT_MS, CONNECTOR_RESULT_MAX_CHARS } from '@edura/shared';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { assertSafeConnectorUrl, pinnedLookup, type SafeUrlOptions } from './ssrf.js';

/** Raw responses above this size are cut off (protects the worker from a hostile server). */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export interface McpEndpoint {
  url: string;
  /** Decrypted Authorization header value, if any. Never log it. */
  authorization?: string | null;
}

export interface McpCallOptions extends SafeUrlOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

function capBody(res: Response): Response {
  if (!res.body) return res;
  let total = 0;
  const limited = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctrl) {
      total += chunk.byteLength;
      if (total > MAX_RESPONSE_BYTES) ctrl.error(new Error('Connector response too large'));
      else ctrl.enqueue(chunk);
    },
  }));
  return new Response(limited, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** An undici dispatcher whose sockets connect only to addresses the SSRF rules accept (checked at connect time). */
export function pinnedDispatcher(opts: SafeUrlOptions): Agent {
  return new Agent({ connect: { lookup: pinnedLookup(opts) as never }, connections: 4 });
}

/**
 * fetch for connector traffic: re-runs the URL guard on every request (scheme, credentials, IP literals),
 * and connects through `dispatcher`, whose DNS lookup re-checks every resolved address and pins the
 * socket to it, so a name that rebinds to a private address after the check cannot be reached.
 */
export function guardedFetch(opts: SafeUrlOptions, dispatcher: Agent): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    await assertSafeConnectorUrl(target, opts);
    const fromRequest: RequestInit = input instanceof Request
      ? { method: input.method, headers: input.headers, body: input.body, signal: input.signal, duplex: 'half' } as RequestInit
      : {};
    const res = await undiciFetch(target, { ...fromRequest, ...init, redirect: 'error', dispatcher } as UndiciRequestInit);
    return capBody(res as unknown as Response);
  }) as typeof fetch;
}

/** Strip secrets / noise from an error before it is stored or shown. */
export function connectorErrorMessage(err: unknown, auth?: string | null): string {
  let msg = err instanceof Error ? err.message : String(err);
  if (auth) msg = msg.split(auth).join('[redacted]');
  if (/abort/i.test(msg) || (err instanceof Error && err.name === 'AbortError')) msg = 'Timed out talking to the connector';
  return msg.replace(/\s+/g, ' ').trim().slice(0, 500) || 'Connector error';
}

/** Open a short-lived MCP client, run `fn`, always close. Times out after 30s overall. */
export async function withMcpClient<T>(endpoint: McpEndpoint, fn: (client: Client, signal: AbortSignal) => Promise<T>, opts: McpCallOptions = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? CONNECTOR_CALL_TIMEOUT_MS;
  const url = await assertSafeConnectorUrl(endpoint.url, opts);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('Timed out talking to the connector')), timeoutMs);
  const onOuterAbort = () => ac.abort(opts.signal?.reason);
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const headers: Record<string, string> = {};
  if (endpoint.authorization) headers.Authorization = endpoint.authorization;
  const guard = { allowLocalhost: opts.allowLocalhost, resolve: opts.resolve };
  const dispatcher = pinnedDispatcher(guard);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers, signal: ac.signal, redirect: 'error' },
    fetch: guardedFetch(guard, dispatcher),
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
  });
  const client = new Client({ name: 'edura-legal', version: '0.2.0' }, { capabilities: {} });
  try {
    await client.connect(transport, { signal: ac.signal, timeout: timeoutMs });
    return await fn(client, ac.signal);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
    await client.close().catch(() => undefined);
    await dispatcher.close().catch(() => undefined);
  }
}

/** tools/list (all pages, capped at 200 tools). */
export async function listMcpTools(endpoint: McpEndpoint, opts: McpCallOptions = {}): Promise<ConnectorTool[]> {
  return withMcpClient(endpoint, async (client, signal) => {
    const out: ConnectorTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await client.listTools(cursor ? { cursor } : undefined, { signal, timeout: opts.timeoutMs ?? CONNECTOR_CALL_TIMEOUT_MS });
      for (const t of res.tools) {
        out.push({
          name: String(t.name).slice(0, 200),
          description: String(t.description ?? t.title ?? '').slice(0, 2000),
          inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        });
      }
      cursor = res.nextCursor;
      if (!cursor || out.length >= 200) break;
    }
    return out.slice(0, 200);
  }, opts);
}

export interface McpToolResult { text: string; isError: boolean; truncated: boolean; links: string[] }

type ContentBlock = { type: string; text?: string; uri?: string; name?: string; mimeType?: string; resource?: { uri?: string; text?: string; mimeType?: string } };

/** Flatten MCP content blocks into text the model can read. */
export function mcpContentToText(result: { content?: unknown; structuredContent?: unknown; toolResult?: unknown }): { text: string; links: string[] } {
  const parts: string[] = [];
  const links: string[] = [];
  const blocks = Array.isArray(result.content) ? (result.content as ContentBlock[]) : [];
  for (const b of blocks) {
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b.type === 'resource' && b.resource) {
      if (b.resource.uri) links.push(b.resource.uri);
      parts.push(typeof b.resource.text === 'string' ? b.resource.text : `[resource ${b.resource.uri ?? ''} (${b.resource.mimeType ?? 'binary'})]`);
    } else if (b.type === 'resource_link') {
      if (b.uri) links.push(b.uri);
      parts.push(`[link] ${b.name ?? ''} ${b.uri ?? ''}`.trim());
    } else if (b.type === 'image' || b.type === 'audio') parts.push(`[${b.type} ${b.mimeType ?? ''} omitted]`);
  }
  if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
  if (!parts.length && result.toolResult !== undefined) parts.push(typeof result.toolResult === 'string' ? result.toolResult : JSON.stringify(result.toolResult, null, 2));
  return { text: parts.join('\n\n'), links };
}

export function truncateConnectorText(text: string, max = CONNECTOR_RESULT_MAX_CHARS): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max) + `\n\n… [truncated: result exceeded ${max.toLocaleString('en-US')} characters]`, truncated: true };
}

/** tools/call, flattened to text and capped at 20k characters. */
export async function callMcpTool(endpoint: McpEndpoint, name: string, args: Record<string, unknown>, opts: McpCallOptions = {}): Promise<McpToolResult> {
  return withMcpClient(endpoint, async (client, signal) => {
    const res = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: opts.timeoutMs ?? CONNECTOR_CALL_TIMEOUT_MS });
    const { text, links } = mcpContentToText(res as Parameters<typeof mcpContentToText>[0]);
    const capped = truncateConnectorText(text || '(the tool returned no content)');
    return { text: capped.text, truncated: capped.truncated, isError: Boolean((res as { isError?: boolean }).isError), links };
  }, opts);
}
