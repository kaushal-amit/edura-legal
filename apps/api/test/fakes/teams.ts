// Fake Bot Framework: OpenID metadata + JWKS (an RSA key generated per run), the Microsoft identity platform
// client-credentials token endpoint for the bot, and a Bot Connector (`{serviceUrl}/v3/conversations/...`) that
// records replies. `sign()` mints inbound tokens the way the Bot Connector service does.
import { generateKeyPairSync, randomBytes, sign as cryptoSign, type KeyObject } from 'node:crypto';
import { bearer, sendJson, startFake, type FakeServer } from './http.js';

export interface FakeTeamsPost { conversationId: string; replyToId: string | null; text: string; textFormat?: string; id: string }

export interface FakeTeams extends FakeServer {
  openIdUrl: string;
  loginBase: string;
  /** serviceUrl to put in activities (the Bot Connector of this fake). */
  serviceUrl: string;
  issuer: string;
  posts: FakeTeamsPost[];
  tokenRequests: number;
  /** A signed inbound token. Override claims (aud, exp, serviceurl, iss) to test the checks. */
  sign(claims?: Record<string, unknown>, opts?: { kid?: string; key?: KeyObject }): string;
  activity(a: { id?: string; text: string; conversationId: string; conversationType?: 'personal' | 'channel' | 'groupChat'; mention?: boolean; tenantId: string; fromName?: string }): Record<string, unknown>;
}

export async function startFakeTeams(opts: { appId: string; secret: string; tenantId: string; botName?: string }): Promise<FakeTeams> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = `kid-${randomBytes(4).toString('hex')}`;
  const issuer = 'https://api.botframework.com';
  const posts: FakeTeamsPost[] = [];
  const accessTokens = new Set<string>();
  const fake: Partial<FakeTeams> & { tokenRequests: number } = { tokenRequests: 0 };
  let base = '';
  let seq = 0;
  const botId = `28:${opts.appId}`;

  const srv = await startFake((req, res) => {
    const p = req.url.pathname;
    if (p === '/v1/.well-known/openidconfiguration') {
      return sendJson(res, 200, { issuer, jwks_uri: `${base}/v1/.well-known/keys`, id_token_signing_alg_values_supported: ['RS256'] });
    }
    if (p === '/v1/.well-known/keys') {
      const jwk = publicKey.export({ format: 'jwk' }) as Record<string, string>;
      return sendJson(res, 200, { keys: [{ ...jwk, kid, use: 'sig', endorsements: ['msteams', 'emulator'] }] });
    }
    if (p === `/${opts.tenantId}/oauth2/v2.0/token` && req.method === 'POST') {
      const f = req.form();
      fake.tokenRequests++;
      if (f.get('grant_type') !== 'client_credentials' || f.get('scope') !== 'https://api.botframework.com/.default') return sendJson(res, 400, { error: 'invalid_request' });
      if (f.get('client_id') !== opts.appId || f.get('client_secret') !== opts.secret) return sendJson(res, 401, { error: 'invalid_client' });
      const t = `bf.${randomBytes(10).toString('hex')}`;
      accessTokens.add(t);
      return sendJson(res, 200, { token_type: 'Bearer', expires_in: 3599, access_token: t });
    }
    const m = /^\/teams\/v3\/conversations\/([^/]+)\/activities(?:\/([^/]+))?$/.exec(p);
    if (m && req.method === 'POST') {
      if (!accessTokens.has(bearer(req) ?? '')) return sendJson(res, 401, { error: { code: 'Unauthorized', message: 'bad token' } });
      const body = req.json<{ type?: string; text?: string; textFormat?: string; replyToId?: string }>();
      if (body.type !== 'message' || !body.text) return sendJson(res, 400, { error: { code: 'BadArgument', message: 'missing text' } });
      const id = `1700000${(++seq).toString().padStart(6, '0')}`;
      posts.push({ conversationId: decodeURIComponent(m[1]!), replyToId: m[2] ? decodeURIComponent(m[2]) : body.replyToId ?? null, text: body.text, textFormat: body.textFormat, id });
      return sendJson(res, 201, { id });
    }
    return sendJson(res, 404, { error: 'not found' });
  });
  base = srv.url;

  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  Object.assign(fake, {
    ...srv,
    openIdUrl: `${srv.url}/v1/.well-known/openidconfiguration`,
    loginBase: srv.url,
    serviceUrl: `${srv.url}/teams/`,
    issuer,
    posts,
    sign(claims: Record<string, unknown> = {}, o: { kid?: string; key?: KeyObject } = {}) {
      const now = Math.floor(Date.now() / 1000);
      const header = b64({ alg: 'RS256', typ: 'JWT', kid: o.kid ?? kid });
      const payload = b64({ iss: issuer, aud: opts.appId, nbf: now - 10, exp: now + 3600, serviceurl: `${srv.url}/teams/`, ...claims });
      const sig = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${payload}`), o.key ?? privateKey).toString('base64url');
      return `${header}.${payload}.${sig}`;
    },
    activity(a: { id?: string; text: string; conversationId: string; conversationType?: string; mention?: boolean; tenantId: string; fromName?: string }) {
      const type = a.conversationType ?? 'channel';
      const mention = a.mention ?? type !== 'personal';
      return {
        type: 'message', id: a.id ?? `act-${randomBytes(6).toString('hex')}`, timestamp: new Date().toISOString(),
        serviceUrl: `${srv.url}/teams/`, channelId: 'msteams',
        from: { id: '29:user-1', name: a.fromName ?? 'Tess Teams', aadObjectId: '6f1c0e5a-0000-4000-8000-000000000001' },
        conversation: { id: a.conversationId, conversationType: type, tenantId: a.tenantId, isGroup: type !== 'personal' },
        recipient: { id: botId, name: opts.botName ?? 'Edura' },
        text: mention ? `<at>${opts.botName ?? 'Edura'}</at> ${a.text}` : a.text,
        entities: mention ? [{ type: 'mention', mentioned: { id: botId, name: opts.botName ?? 'Edura' }, text: `<at>${opts.botName ?? 'Edura'}</at>` }] : [],
        channelData: { tenant: { id: a.tenantId }, ...(type === 'channel' ? { teamsChannelId: '19:general@thread.tacv2', teamsTeamId: '19:team@thread.tacv2' } : {}) },
      };
    },
  });
  return fake as FakeTeams;
}
