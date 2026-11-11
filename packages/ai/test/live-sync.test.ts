// Phase 5 — live sync and Teams (agent L): pure helpers and the Bot Framework JWT check (against a local OpenID server).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Citation } from '@edura/shared';
import {
  assertTeamsServiceUrl, assistAnswerToTeams, buildMailThreadEml, buildTeamsManifestZip, gmailMessageParts, liveSecretMatches,
  livePushConfig, mailAuthorizeUrl, mailOAuthConfig, mailThreadAsEmail, mailThreadTranscript, normalizeServiceUrl, parseGmailPush,
  resetTeamsKeyCache, signMailOAuthState, teamsManifest, teamsMentionText, teamsTokenAudience, verifyMailOAuthState, verifyTeamsJwt,
  type MailThreadFull,
} from '../src/modules/live-sync.js';
import { channelsSha256, dmsImportBlocker } from '../src/modules/channels.js';

process.env.SESSION_SECRET ??= 'unit-test-secret';

const APP_ID = '11111111-2222-4333-8444-555555555555';
const SERVICE_URL = 'https://smba.trafficmanager.net/emea/';

describe('Teams Bot Framework JWT', () => {
  let server: Server;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'test-kid-1';
  let metadataHits = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/openid') { metadataHits++; return res.end(JSON.stringify({ jwks_uri: `${base}/keys` })); }
      if (req.url === '/keys') return res.end(JSON.stringify({ keys: [{ ...(publicKey.export({ format: 'jwk' }) as object), kid, endorsements: ['msteams'] }] }));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.TEAMS_OPENID_METADATA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/openid`;
    resetTeamsKeyCache();
  });
  afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

  const token = (claims: Record<string, unknown> = {}, o: { kid?: string; key?: KeyObject; alg?: string } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const h = Buffer.from(JSON.stringify({ alg: o.alg ?? 'RS256', kid: o.kid ?? kid })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ iss: 'https://api.botframework.com', aud: APP_ID, nbf: now - 5, exp: now + 600, serviceurl: SERVICE_URL, ...claims })).toString('base64url');
    return `Bearer ${h}.${p}.${cryptoSign('RSA-SHA256', Buffer.from(`${h}.${p}`), o.key ?? privateKey).toString('base64url')}`;
  };
  const check = (authorization: string | undefined, extra: Partial<Parameters<typeof verifyTeamsJwt>[0]> = {}) =>
    verifyTeamsJwt({ authorization, serviceUrl: SERVICE_URL, channelId: 'msteams', audiences: [APP_ID], ...extra });

  it('accepts a valid token and caches the keys', async () => {
    const r = await check(token());
    expect(r).toMatchObject({ ok: true, claims: { aud: APP_ID } });
    await check(token());
    expect(metadataHits).toBe(1);
    expect(teamsTokenAudience(token())).toBe(APP_ID);
  });

  it('rejects a bad signature, another key, and non-RS256 tokens', async () => {
    const t = token();
    const tampered = t.slice(0, -4) + (t.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(await check(tampered)).toMatchObject({ ok: false, reason: 'signature' });
    expect(await check(token({}, { key: other.privateKey }))).toMatchObject({ ok: false, reason: 'signature' });
    expect(await check(token({}, { alg: 'HS256' }))).toMatchObject({ ok: false, reason: 'algorithm' });
    expect(await check(token({}, { kid: 'nope' }))).toMatchObject({ ok: false, reason: 'unknown_key' });
    expect(await check(undefined)).toMatchObject({ ok: false, reason: 'missing' });
    expect(await check('Bearer x.y')).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('checks issuer, audience, expiry and not-before with 5 minutes of skew', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await check(token({ iss: 'https://sts.windows.net/x/' }))).toMatchObject({ ok: false, reason: 'issuer' });
    expect(await check(token({ aud: 'someone-else' }))).toMatchObject({ ok: false, reason: 'audience' });
    expect(await check(token({ exp: now - 200 }))).toMatchObject({ ok: true });
    expect(await check(token({ exp: now - 400 }))).toMatchObject({ ok: false, reason: 'expired' });
    expect(await check(token({ nbf: now + 200 }))).toMatchObject({ ok: true });
    expect(await check(token({ nbf: now + 400 }))).toMatchObject({ ok: false, reason: 'not_yet_valid' });
  });

  it('requires the serviceurl claim to match the activity and the key to be endorsed for the channel', async () => {
    expect(await check(token(), { serviceUrl: 'https://evil.example.com/' })).toMatchObject({ ok: false, reason: 'service_url' });
    expect(await check(token({ serviceurl: undefined }))).toMatchObject({ ok: false, reason: 'service_url' });
    expect(await check(token(), { serviceUrl: 'https://SMBA.trafficmanager.net/emea' })).toMatchObject({ ok: true });
    expect(await check(token(), { channelId: 'slack' })).toMatchObject({ ok: false, reason: 'endorsement' });
    expect(normalizeServiceUrl('https://A.example.com/x/')).toBe('https://a.example.com/x');
  });

  it('only sends replies to HTTPS service URLs', () => {
    expect(assertTeamsServiceUrl('https://smba.trafficmanager.net/emea/')).toBe('https://smba.trafficmanager.net/emea');
    expect(() => assertTeamsServiceUrl('http://169.254.169.254/')).toThrow(/HTTPS/);
    expect(() => assertTeamsServiceUrl('not a url')).toThrow();
  });
});

describe('Teams text and manifest', () => {
  it('strips the bot mention and HTML', () => {
    expect(teamsMentionText('<at>Edura</at> What is &quot;consideration&quot;?')).toBe('What is "consideration"?');
    expect(teamsMentionText('<p><at>Edura</at> request: review the <b>NDA</b></p>')).toBe('request: review the NDA');
  });

  it('formats an answer with numbered source links and an Edura link', () => {
    const citations = [
      { index: 1, target: { kind: 'source', url: 'https://law.example.com/a', title: 'Case [A]' } },
      { index: 2, target: { kind: 'file', fileId: 'f', fileName: 'Brief.pdf', page: 3 } },
    ] as unknown as Citation[];
    const out = assistAnswerToTeams('The rule applies [[c:1]] and here [[c:2]].', citations, 'https://app.example.com/t/1');
    expect(out).toContain('[[1]](https://law.example.com/a)');
    expect(out).toContain('[[2]](https://app.example.com/t/1)');
    expect(out).toContain('1. [Case A](https://law.example.com/a)');
    expect(out).toContain('[Open in Edura](https://app.example.com/t/1)');
    expect(out).not.toContain('[[c:');
    expect(assistAnswerToTeams('x'.repeat(30_000), [], 'https://e/t').length).toBeLessThanOrEqual(20_000);
  });

  it('builds an installable app package (manifest 1.17 + two icons)', async () => {
    const zip = await JSZip.loadAsync(await buildTeamsManifestZip({ botAppId: APP_ID, name: 'Edura Legal', webOrigin: 'https://app.edura.example', apiOrigin: 'https://api.edura.example' }));
    expect(Object.keys(zip.files).sort()).toEqual(['color.png', 'manifest.json', 'outline.png']);
    const m = JSON.parse(await zip.file('manifest.json')!.async('string'));
    expect(m).toMatchObject({ manifestVersion: '1.17', id: APP_ID, bots: [{ botId: APP_ID, scopes: ['personal', 'team', 'groupChat'] }], icons: { color: 'color.png', outline: 'outline.png' } });
    expect(m.validDomains).toEqual(['app.edura.example', 'api.edura.example']);
    const png = await zip.file('color.png')!.async('nodebuffer');
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(192);
    expect((await zip.file('outline.png')!.async('nodebuffer')).readUInt32BE(16)).toBe(32);
    expect(teamsManifest({ botAppId: APP_ID, name: 'X', webOrigin: 'http://localhost:3000', apiOrigin: 'http://localhost:4000' }).validDomains).toEqual([]);
  });
});

describe('mailboxes', () => {
  const thread: MailThreadFull = {
    id: 't1', subject: 'Lease renewal — Unit 4',
    messages: [
      { id: 'm1', from: 'Ana <ana@client.example>', to: ['legal@firm.example'], cc: [], date: '2026-11-01T10:00:00.000Z', subject: 'Lease renewal — Unit 4', body: 'Can we renew on the same terms?', attachments: [{ id: 'a1', name: 'lease.pdf', mimeType: 'application/pdf', size: 10 }] },
      { id: 'm2', from: 'legal@firm.example', to: ['ana@client.example'], cc: ['boss@firm.example'], date: '2026-11-02T09:00:00.000Z', subject: 'Re: Lease renewal — Unit 4', body: 'Yes, with a 3% uplift.', attachments: [] },
    ],
  };

  it('turns a thread into one email for the summariser and into an .eml', () => {
    const t = mailThreadTranscript(thread);
    expect(t).toContain('----- Message 1 of 2 -----');
    expect(t).toContain('Attachments: lease.pdf');
    expect(t.indexOf('Can we renew')).toBeLessThan(t.indexOf('3% uplift'));
    expect(mailThreadAsEmail(thread)).toMatchObject({ subject: 'Lease renewal — Unit 4', from: 'legal@firm.example', cc: ['boss@firm.example'] });
    const eml = buildMailThreadEml(thread, { provider: 'gmail', account: 'legal@firm.example' }).toString('utf8');
    expect(eml).toMatch(/^From: Ana <ana@client\.example>\r\n/);
    expect(eml).toContain('Subject: =?UTF-8?B?');
    expect(eml).toContain('X-Edura-Source: gmail-mailbox');
    expect(eml).toContain('\r\n\r\n----- Message 1 of 2 -----');
    expect(mailThreadTranscript(thread, 200).startsWith('[Earlier messages trimmed]')).toBe(true);
  });

  it('reads Gmail payloads: text/plain first, HTML converted, attachments listed', () => {
    const b = (s: string) => Buffer.from(s).toString('base64url');
    const r = gmailMessageParts({
      mimeType: 'multipart/mixed', parts: [
        { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: b('<p>Hello <b>there</b></p>') } }] },
        { partId: '2', mimeType: 'application/pdf', filename: 'a/b/deal.pdf', body: { attachmentId: 'ATT1', size: 1234 } },
      ],
    });
    expect(r.text).toBe('Hello there');
    expect(r.attachments).toEqual([{ id: 'ATT1', name: 'deal.pdf', mimeType: 'application/pdf', size: 1234 }]);
    expect(gmailMessageParts({ mimeType: 'text/plain', body: { data: b('plain body') } }).text).toBe('plain body');
  });

  it('parses Gmail Pub/Sub pushes', () => {
    const data = Buffer.from(JSON.stringify({ emailAddress: 'A@Example.com', historyId: 9876 })).toString('base64');
    expect(parseGmailPush({ message: { data, messageId: '1' }, subscription: 's' })).toEqual({ emailAddress: 'a@example.com', historyId: '9876' });
    expect(parseGmailPush({ message: { data: 'not json' } })).toBeNull();
    expect(parseGmailPush(null)).toBeNull();
  });

  it('signs OAuth state bound to the user and provider, with PKCE', () => {
    const { state, nonce } = signMailOAuthState({ workspaceId: 'w', userId: 'u', provider: 'outlook' });
    expect(verifyMailOAuthState(state)).toMatchObject({ w: 'w', u: 'u', p: 'outlook', n: nonce });
    expect(verifyMailOAuthState(state.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).toBeNull();
    expect(verifyMailOAuthState(state, Date.now() + 3600_000)).toBeNull();
    process.env.MS_CLIENT_ID = 'c';
    process.env.MS_CLIENT_SECRET = 's';
    const url = new URL(mailAuthorizeUrl(mailOAuthConfig('outlook'), { state, nonce, redirectUri: 'https://x/cb' }));
    expect(url.searchParams.get('scope')).toBe('offline_access User.Read Mail.Read');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });
});

describe('push configuration and secrets', () => {
  it('needs a public HTTPS base unless forced on, and can be turned off', () => {
    const keep = { ...process.env };
    delete process.env.DMS_WEBHOOK_BASE;
    delete process.env.API_PUBLIC_URL;
    delete process.env.DMS_PUSH;
    expect(livePushConfig()).toMatchObject({ enabled: false });
    process.env.API_PUBLIC_URL = 'http://localhost:4000';
    expect(livePushConfig().enabled).toBe(false);
    process.env.DMS_PUSH = 'on';
    expect(livePushConfig()).toMatchObject({ enabled: true, base: 'http://localhost:4000' });
    process.env.DMS_PUSH = '';
    process.env.API_PUBLIC_URL = 'https://api.example.com/';
    expect(livePushConfig()).toMatchObject({ enabled: true, base: 'https://api.example.com' });
    process.env.DMS_PUSH = 'off';
    expect(livePushConfig().enabled).toBe(false);
    process.env = keep;
  });

  it('compares channel tokens / clientState against their stored hash', () => {
    const h = channelsSha256('s3cret');
    expect(liveSecretMatches('s3cret', h)).toBe(true);
    expect(liveSecretMatches('s3cret!', h)).toBe(false);
    expect(liveSecretMatches('', h)).toBe(false);
    expect(liveSecretMatches('s3cret', null)).toBe(false);
  });

  it('flags files that cannot be imported', () => {
    expect(dmsImportBlocker('a.pdf', 10)).toBeNull();
    expect(dmsImportBlocker('setup.exe', 10)).toMatch(/Unsupported/);
    expect(dmsImportBlocker('big.pdf', 10_000_000_000)).toMatch(/limit/);
  });
});
