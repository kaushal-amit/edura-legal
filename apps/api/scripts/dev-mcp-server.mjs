#!/usr/bin/env node
/**
 * Tiny MCP server (Streamable HTTP, stateless) for local development and tests.
 *
 *   node apps/api/scripts/dev-mcp-server.mjs [--port 8765] [--token secret]
 *
 * Register it in Settings → Connectors with URL http://localhost:8765/mcp (and, with --token,
 * Authorization "Bearer secret"). Tools:
 *   - echo          { text }                 → returns the text
 *   - lookup_matter { query }                → a deterministic fake matter record
 *
 * Also importable: `const srv = await startDevMcpServer({ port: 0 }); srv.url; await srv.close();`
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const MATTERS = [
  { id: 'M-1001', name: 'Northwind / Contoso supply dispute', client: 'Northwind Traders', status: 'open', lead: 'A. Patel', jurisdiction: 'England & Wales', notes: 'Claim for late delivery under the 2023 Master Supply Agreement; limitation of liability clause 12.3 in issue.' },
  { id: 'M-1002', name: 'Fabrikam Series B financing', client: 'Fabrikam Inc.', status: 'open', lead: 'J. Moreno', jurisdiction: 'Delaware', notes: 'Lead investor term sheet signed; disclosure schedules due Friday.' },
  { id: 'M-1003', name: 'Litware employment arbitration', client: 'Litware Ltd', status: 'closed', lead: 'S. Okafor', jurisdiction: 'New York', notes: 'Settled; non-compete narrowed to 6 months.' },
];

function findMatter(query) {
  const q = String(query ?? '').toLowerCase();
  return MATTERS.find((m) => m.id.toLowerCase() === q)
    ?? MATTERS.find((m) => [m.name, m.client, m.notes].some((s) => s.toLowerCase().includes(q)))
    ?? null;
}

function buildServer() {
  const server = new McpServer({ name: 'edura-dev-mcp', version: '1.0.0' });
  server.registerTool('echo', {
    title: 'Echo',
    description: 'Echo the given text back. Useful for testing connectors.',
    inputSchema: { text: z.string().describe('Text to echo back') },
  }, async ({ text }) => ({ content: [{ type: 'text', text: `echo: ${text}` }] }));
  server.registerTool('lookup_matter', {
    title: 'Look up a matter',
    description: 'Look up a matter in the practice-management system by id (e.g. M-1001), client or keyword. Returns the matter record.',
    inputSchema: { query: z.string().describe('Matter id, client name or keyword') },
  }, async ({ query }) => {
    const m = findMatter(query);
    if (!m) return { content: [{ type: 'text', text: `No matter found for "${query}".` }], isError: true };
    const text = [
      `Matter ${m.id}: ${m.name}`, `Client: ${m.client}`, `Status: ${m.status}`, `Lead: ${m.lead}`,
      `Jurisdiction: ${m.jurisdiction}`, `Notes: ${m.notes}`,
    ].join('\n');
    return { content: [{ type: 'text', text }], structuredContent: m };
  });
  return server;
}

/** Start the server. `port: 0` picks a random free port. */
export async function startDevMcpServer({ port = 8765, host = '127.0.0.1', token = null, path = '/mcp' } = {}) {
  const calls = [];
  const http = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== path) { res.writeHead(404).end('Not found'); return; }
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }));
      return;
    }
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    try {
      // Read the body ourselves so tests can observe which tools were called.
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      for (const m of [].concat(body ?? [])) if (m?.method === 'tools/call') calls.push({ name: m.params?.name, arguments: m.params?.arguments ?? {} });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null }));
      console.error('[dev-mcp] request failed:', err instanceof Error ? err.message : err);
    }
  });
  await new Promise((resolve, reject) => { http.once('error', reject); http.listen(port, host, resolve); });
  const actual = http.address().port;
  return {
    port: actual,
    url: `http://localhost:${actual}${path}`,
    calls,
    close: () => new Promise((resolve) => { http.closeAllConnections?.(); http.close(() => resolve()); }),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const srv = await startDevMcpServer({ port: Number(arg('port') ?? process.env.DEV_MCP_PORT ?? 8765), token: arg('token') ?? process.env.DEV_MCP_TOKEN ?? null });
  console.log(`[dev-mcp] listening on ${srv.url}${arg('token') ? ' (Bearer token required)' : ''}`);
  process.on('SIGINT', () => { void srv.close().then(() => process.exit(0)); });
}
