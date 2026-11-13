/**
 * Phase 11 — B2: hosted MCP server e2e against the compiled API (dist/) and the docker Postgres + Redis.
 * OAuth metadata, dynamic registration, authorization code + PKCE (consent through the consent page's API),
 * refresh rotation and reuse detection, revocation, MCP initialize / tools/list / tools/call for every tool with the
 * mock model, access enforcement (an ethical wall hides a Vault project), the admin switch (403) and 401s with
 * WWW-Authenticate. Skipped when Postgres or Redis is unreachable.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { signupVerified } from './verify-helper.js';
import { enablePreview } from './p11-preview-helper.js'; // Phase 11 — B3
import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from mcp_tokens limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[mcp e2e] Postgres/Redis (or the phase11-m tables) not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@mcp-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const REDIRECT = 'https://assistant.example/oauth/callback';
const MCP_ACCEPT = 'application/json, text/event-stream';
const ORIGIN_RE = (path: string) => new RegExp('^http://127\\.0\\.0\\.1:\\d+' + path.replace(/[.]/g, '\\.') + '$');

type Agent = ReturnType<typeof request.agent>;
interface Tokens { access_token: string; refresh_token: string; expires_in: number; scope: string; token_type: string }

const b64url = (b: Buffer) => b.toString('base64url');
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

describe.skipIf(!ok)('hosted MCP server e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: Agent; let member: Agent;
  let workspaceId: string; let memberId: string;
  let clientId: string;
  let projectId: string; let walledId: string;
  let tokens: Tokens;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');

  const authorizeQuery = (challenge: string, extra: Record<string, string> = {}) => ({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    state: 'st-' + run, scope: 'edura.assist edura.vault', ...extra,
  });

  /** Consent (as the web page does it) + token exchange. */
  async function connect(agent: Agent, extra: Record<string, string> = {}): Promise<Tokens> {
    const { verifier, challenge } = pkce();
    const q = authorizeQuery(challenge, extra);
    const consent = await agent.get('/api/oauth/consent').query(q);
    expect(consent.status).toBe(200);
    const decide = await agent.post('/api/oauth/consent').send({ ...q, approve: true });
    expect(decide.status).toBe(200);
    const back = new URL(decide.body.redirectTo);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe(q.state);
    const t = await request(http).post('/api/oauth/token').type('form')
      .send({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
    expect(t.status).toBe(200);
    return t.body as Tokens;
  }

  let rpcId = 0;
  const rpc = (token: string | null, method: string, params: Record<string, unknown> = {}) => {
    const r = request(http).post('/api/mcp').set('Accept', MCP_ACCEPT).set('Content-Type', 'application/json');
    if (token) r.set('Authorization', `Bearer ${token}`);
    return r.send({ jsonrpc: '2.0', id: ++rpcId, method, params });
  };
  const callTool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args });
    expect(r.status).toBe(200);
    expect(r.body.error).toBeUndefined();
    return r.body.result as { content: { type: string; text: string }[]; isError?: boolean };
  };

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
    const keys = [...await redis.keys('edura:mcp:reg:*'), ...await redis.keys('edura:mcp:rl:*')];
    if (keys.length) await redis.del(...keys);

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `MCP ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    const m = await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Max Member', workspaceName: 'ignored' });
    expect(m.status).toBe(201);
    memberId = m.body.user.id;
    expect(m.body.workspace.id).toBe(workspaceId);
    await enablePreview(owner, ['mcp_server']); // Phase 11 — B3: MCP server access is a preview feature
    // Public sources stay off so no test reaches the network; ask_source is checked against a source enabled below.
    await db.getDb().update(db.workspaces).set({ settings: db.sql`${db.workspaces.settings} || '{"enabledSources":[]}'::jsonb` }).where(db.eq(db.workspaces.id, workspaceId));

    // The member's own project with one document, and a project behind an ethical wall for the member.
    const p = await member.post('/api/projects').send({ name: `Leases ${run}` });
    projectId = p.body.id;
    const up = await member.post(`/api/projects/${projectId}/files`)
      .attach('files', Buffer.from('LEASE AGREEMENT\n\n1. Rent\nThe tenant shall pay rent of 4,000 euros per month, due on the first day of each month.\n\n2. Term\nThe lease runs for five years.'), 'Lease.txt');
    expect(up.status).toBe(201);
    for (const f of up.body as { id: string }[]) await retrieval.ingestFile(f.id).catch(() => undefined);
    // Even a project the member owns is hidden once an ethical wall screens them from it.
    const w = await member.post('/api/projects').send({ name: `Walled ${run}` });
    walledId = w.body.id;
    const wallRes = await owner.post('/api/walls').send({
      name: 'Conflict', reason: 'Acts for the other side',
      resources: [{ resourceType: 'project', resourceId: walledId }], principals: [{ principalType: 'user', principalId: memberId }],
    });
    expect(wallRes.status, JSON.stringify(wallRes.body)).toBe(201);
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.files).where(db.eq(db.files.workspaceId, workspaceId)).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    if (clientId) await d.delete(db.mcpClients).where(db.eq(db.mcpClients.clientId, clientId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@mcp-e2e.edura.test`)).catch(() => undefined);
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('serves protected resource and authorization server metadata', async () => {
    const prm = await request(http).get('/.well-known/oauth-protected-resource/api/mcp');
    expect(prm.status).toBe(200);
    expect(prm.body.resource).toMatch(/\/api\/mcp$/);
    const base = prm.body.authorization_servers[0];
    expect(prm.body.resource).toBe(`${base}/api/mcp`);
    expect(prm.body.scopes_supported).toEqual(['edura.assist', 'edura.vault']);
    // supertest binds a fresh port per request, so origins are compared by shape across requests.
    expect((await request(http).get('/.well-known/oauth-protected-resource')).body.resource).toMatch(ORIGIN_RE('/api/mcp'));
    expect((await request(http).get('/api/.well-known/oauth-protected-resource/api/mcp')).status).toBe(200);

    const asm = await request(http).get('/.well-known/oauth-authorization-server');
    expect(asm.status).toBe(200);
    const iss = asm.body.issuer as string;
    expect(iss).toMatch(ORIGIN_RE(''));
    expect(asm.body).toMatchObject({
      authorization_endpoint: `${iss}/api/oauth/authorize`, token_endpoint: `${iss}/api/oauth/token`,
      registration_endpoint: `${iss}/api/oauth/register`, revocation_endpoint: `${iss}/api/oauth/revoke`,
      code_challenge_methods_supported: ['S256'], response_types_supported: ['code'],
    });
  });

  it('answers 401 with WWW-Authenticate pointing at the resource metadata', async () => {
    const none = await rpc(null, 'tools/list');
    expect(none.status).toBe(401);
    const m = /^Bearer resource_metadata="([^"]+)"$/.exec(none.headers['www-authenticate'] ?? '');
    expect(m?.[1]).toMatch(ORIGIN_RE('/.well-known/oauth-protected-resource/api/mcp'));
    const bad = await rpc('edm_at_' + 'x'.repeat(43), 'tools/list');
    expect(bad.status).toBe(401);
    expect(bad.headers['www-authenticate']).toContain('error="invalid_token"');
    expect(bad.headers['www-authenticate']).toContain('resource_metadata=');
  });

  it('allows browser-based MCP clients from any origin without credentials; the rest of the API stays locked to WEB_ORIGIN', async () => {
    const evil = 'https://some-mcp-client.example';
    const pre = await request(http).options('/api/mcp').set('Origin', evil).set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization, content-type, mcp-protocol-version');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('*');
    expect(pre.headers['access-control-allow-headers']).toMatch(/authorization/i);
    expect(pre.headers['access-control-allow-credentials']).toBeUndefined();
    const unauth = await request(http).post('/api/mcp').set('Origin', evil).send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(unauth.status).toBe(401);
    expect(unauth.headers['access-control-allow-origin']).toBe('*');
    expect(unauth.headers['access-control-expose-headers']).toMatch(/WWW-Authenticate/);
    expect(unauth.headers['access-control-allow-credentials']).toBeUndefined();
    const meta = await request(http).get('/.well-known/oauth-authorization-server').set('Origin', evil);
    expect(meta.headers['access-control-allow-origin']).toBe('*');
    // Cookie-authenticated routes (including the consent page API) never answer a foreign origin.
    for (const p of ['/api/auth/me', '/api/oauth/consent']) {
      const r = await request(http).get(p).set('Origin', evil);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('registers clients dynamically and validates redirect URIs', async () => {
    const r = await request(http).post('/api/oauth/register').send({ client_name: 'Test Assistant', redirect_uris: [REDIRECT] });
    expect(r.status).toBe(201);
    expect(r.body.client_id).toMatch(/^mcpc_/);
    expect(r.body.client_secret).toBeUndefined();
    expect(r.body.token_endpoint_auth_method).toBe('none');
    clientId = r.body.client_id;
    const bad = await request(http).post('/api/oauth/register').send({ client_name: 'X', redirect_uris: ['http://evil.example/cb'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_redirect_uri');
    const conf = await request(http).post('/api/oauth/register').send({ client_name: 'Confidential', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_post' });
    expect(conf.status).toBe(201);
    expect(conf.body.client_secret).toMatch(/^mcps_/);
    await db.getDb().delete(db.mcpClients).where(db.eq(db.mcpClients.clientId, conf.body.client_id));
  });

  it('validates the authorization request and sends the browser to the consent page', async () => {
    const { challenge } = pkce();
    const ok = await request(http).get('/api/oauth/authorize').query(authorizeQuery(challenge));
    expect(ok.status).toBe(302);
    expect(ok.headers.location).toMatch(/\/oauth\/authorize\?/);
    expect(ok.headers.location).toContain(`client_id=${clientId}`);
    // Unregistered redirect URI: shown, never redirected.
    const wrong = await request(http).get('/api/oauth/authorize').query(authorizeQuery(challenge, { redirect_uri: 'https://evil.example/cb' }));
    expect(wrong.status).toBe(400);
    // No PKCE / plain PKCE: error back to the client.
    const plain = await request(http).get('/api/oauth/authorize').query(authorizeQuery(challenge, { code_challenge_method: 'plain' }));
    expect(plain.status).toBe(302);
    expect(new URL(plain.headers.location).searchParams.get('error')).toBe('invalid_request');
  });

  it('refuses consent while the admin has MCP switched off, and only admins change the setting', async () => {
    const { challenge } = pkce();
    const off = await member.get('/api/oauth/consent').query(authorizeQuery(challenge));
    expect(off.status).toBe(403);
    expect((await member.put('/api/mcp-server/settings').send({ enabled: true, redirectPatterns: [] })).status).toBe(403);
    const s = await owner.put('/api/mcp-server/settings').send({ enabled: true, redirectPatterns: ['https://other.example/*'] });
    expect(s.status).toBe(200);
    expect(s.body.serverUrl).toMatch(/\/api\/mcp$/);
    const blocked = await member.get('/api/oauth/consent').query(authorizeQuery(challenge));
    expect(blocked.status).toBe(403);
    expect((await owner.put('/api/mcp-server/settings').send({ enabled: true, redirectPatterns: ['https://assistant.example/*'] })).status).toBe(200);
    const shown = await member.get('/api/oauth/consent').query(authorizeQuery(challenge));
    expect(shown.status).toBe(200);
    expect(shown.body).toMatchObject({ client: { name: 'Test Assistant', redirectHost: 'assistant.example' }, scopes: ['edura.assist', 'edura.vault'], workspace: { id: workspaceId } });
  });

  it('runs the code + PKCE flow; codes work once and need the right verifier', async () => {
    const { verifier, challenge } = pkce();
    const q = authorizeQuery(challenge);
    const deny = await member.post('/api/oauth/consent').send({ ...q, approve: false });
    expect(new URL(deny.body.redirectTo).searchParams.get('error')).toBe('access_denied');

    const d = await member.post('/api/oauth/consent').send({ ...q, approve: true });
    const code = new URL(d.body.redirectTo).searchParams.get('code')!;
    const wrong = await request(http).post('/api/oauth/token').type('form')
      .send({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: pkce().verifier });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('invalid_grant');
    const again = await request(http).post('/api/oauth/token').type('form')
      .send({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
    expect(again.body.error).toBe('invalid_grant'); // the code was spent by the failed attempt

    tokens = await connect(member);
    expect(tokens.token_type).toBe('Bearer');
    expect(tokens.access_token).toMatch(/^edm_at_/);
    expect(tokens.refresh_token).toMatch(/^edm_rt_/);
    expect(tokens.expires_in).toBe(3600);
    const [row] = await db.getDb().select().from(db.mcpTokens).where(db.eq(db.mcpTokens.tokenHash, createHash('sha256').update(tokens.access_token).digest('hex')));
    expect(row?.kind).toBe('access'); // hashed at rest
  });

  it('initializes and lists the five tools', async () => {
    const init = await rpc(tokens.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe('edura-legal');
    expect(init.body.result.protocolVersion).toBe('2025-06-18');
    expect(init.body.result.capabilities.tools).toBeTruthy();
    const list = await rpc(tokens.access_token, 'tools/list');
    expect(list.status).toBe(200);
    expect(list.body.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(['ask', 'ask_source', 'ask_vault', 'list_sources', 'list_vaults']);
  });

  it('list_sources and ask_source follow the workspace sources', async () => {
    const none = await callTool(tokens.access_token, 'list_sources');
    expect(none.content[0]!.text).toContain('No knowledge sources are enabled');
    const off = await callTool(tokens.access_token, 'ask_source', { source_id: 'ecfr', question: 'What is 12 CFR 1026?' });
    expect(off.isError).toBe(true);
    expect(off.content[0]!.text).toContain('not available');
    await db.getDb().update(db.workspaces).set({ settings: db.sql`${db.workspaces.settings} || '{"enabledSources":["ecfr"]}'::jsonb` }).where(db.eq(db.workspaces.id, workspaceId));
    const one = await callTool(tokens.access_token, 'list_sources');
    expect(one.content[0]!.text).toContain('`ecfr`');
    const answer = await callTool(tokens.access_token, 'ask_source', { source_id: 'ecfr', question: 'What does Regulation Z cover?' });
    expect(answer.isError).toBeFalsy();
    expect(answer.content[0]!.text).toMatch(/Open in Edura: .*\/t\/[0-9a-f-]{36}/);
    await db.getDb().update(db.workspaces).set({ settings: db.sql`${db.workspaces.settings} || '{"enabledSources":[]}'::jsonb` }).where(db.eq(db.workspaces.id, workspaceId));
  }, 120_000);

  it('list_vaults shows accessible projects and hides walled ones', async () => {
    const r = await callTool(tokens.access_token, 'list_vaults');
    expect(r.content[0]!.text).toContain(projectId);
    expect(r.content[0]!.text).not.toContain(walledId);
    expect(r.content[0]!.text).toContain(`/vault/${projectId}`);
  });

  it('ask_vault answers with citations linking back to Edura; a walled project is refused', async () => {
    const r = await callTool(tokens.access_token, 'ask_vault', { project_id: projectId, question: 'What is the monthly rent?' });
    expect(r.isError).toBeFalsy();
    const t = r.content[0]!.text;
    expect(t).toContain('**Sources**');
    expect(t).toMatch(/\/files\/[0-9a-f-]{36}/);
    expect(t).not.toContain('[[c:');
    const walled = await callTool(tokens.access_token, 'ask_vault', { project_id: walledId, question: 'Anything?' });
    expect(walled.isError).toBe(true);
    expect(walled.content[0]!.text).toContain('not found');
    const viaAsk = await callTool(tokens.access_token, 'ask', { question: 'Anything?', vault_project_ids: [walledId] });
    expect(viaAsk.isError).toBe(true);
  }, 120_000);

  it('ask answers over a Vault project and is audited', async () => {
    const r = await callTool(tokens.access_token, 'ask', { question: 'How long does the lease run?', vault_project_ids: [projectId], sources: [] });
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toContain('Open in Edura:');
    const audit = await db.getDb().select({ action: db.auditEvents.action, metadata: db.auditEvents.metadata }).from(db.auditEvents)
      .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'mcp.tool_call')));
    const tools = audit.map((a) => (a.metadata as { tool: string }).tool);
    for (const t of ['list_sources', 'ask_source', 'list_vaults', 'ask_vault', 'ask']) expect(tools).toContain(t);
  }, 120_000);

  it('a narrower scope exposes fewer tools', async () => {
    const t = await connect(member, { scope: 'edura.assist' });
    const list = await rpc(t.access_token, 'tools/list');
    expect(list.body.result.tools.map((x: { name: string }) => x.name).sort()).toEqual(['ask', 'ask_source', 'list_sources']);
    tokens = await connect(member); // back to both scopes for the rest
  });

  it('rotates refresh tokens and revokes the grant when a spent one is reused', async () => {
    const r1 = await request(http).post('/api/oauth/token').type('form').send({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(tokens.refresh_token);
    expect((await rpc(r1.body.access_token, 'tools/list')).status).toBe(200);
    const reuse = await request(http).post('/api/oauth/token').type('form').send({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error).toBe('invalid_grant');
    expect((await rpc(r1.body.access_token, 'tools/list')).status).toBe(401);
    const after = await request(http).post('/api/oauth/token').type('form').send({ grant_type: 'refresh_token', refresh_token: r1.body.refresh_token, client_id: clientId });
    expect(after.body.error).toBe('invalid_grant');
  });

  it('revocation endpoint: revoking the refresh token ends the connection', async () => {
    const t = await connect(member);
    expect((await rpc(t.access_token, 'tools/list')).status).toBe(200);
    const r = await request(http).post('/api/oauth/revoke').type('form').send({ token: t.refresh_token, client_id: clientId });
    expect(r.status).toBe(200);
    expect((await rpc(t.access_token, 'tools/list')).status).toBe(401);
  });

  it('expired access tokens get 401', async () => {
    tokens = await connect(member);
    await db.getDb().update(db.mcpTokens).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(db.eq(db.mcpTokens.tokenHash, createHash('sha256').update(tokens.access_token).digest('hex')));
    const r = await rpc(tokens.access_token, 'tools/list');
    expect(r.status).toBe(401);
    expect(r.headers['www-authenticate']).toContain('invalid_token');
  });

  it('Connected assistants: members see their own, admins see and revoke all', async () => {
    tokens = await connect(member);
    const mine = await member.get('/api/mcp-server/grants');
    expect(mine.status).toBe(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ client: { name: 'Test Assistant' }, mine: true });
    expect((await member.get('/api/mcp-server/grants?all=1')).status).toBe(403);
    expect((await owner.get('/api/mcp-server/grants')).body).toHaveLength(0);
    const all = await owner.get('/api/mcp-server/grants?all=1');
    expect(all.body.map((g: { user: { id: string } }) => g.user.id)).toContain(memberId);
    expect((await owner.delete(`/api/mcp-server/grants/${mine.body[0].id}`)).status).toBe(204);
    expect((await rpc(tokens.access_token, 'tools/list')).status).toBe(401);
    expect((await member.get('/api/mcp-server/grants')).body).toHaveLength(0);
    const audit = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
    const actions = new Set(audit.map((a) => a.action));
    for (const a of ['mcp.grant', 'mcp.deny', 'mcp.revoke', 'mcp.token_reuse', 'mcp.tool_call', 'mcp.settings_update']) expect(actions).toContain(a);
  });

  it('an admin switching MCP off gives 403 to valid tokens', async () => {
    tokens = await connect(member);
    expect((await rpc(tokens.access_token, 'tools/list')).status).toBe(200);
    expect((await owner.put('/api/mcp-server/settings').send({ enabled: false, redirectPatterns: [] })).status).toBe(200);
    expect((await rpc(tokens.access_token, 'tools/list')).status).toBe(403);
  });
});
