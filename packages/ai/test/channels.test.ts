import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  assistAnswerToSlack, channelsCleanSubject, channelsInboundSecret, channelsMessageIds, channelsParseAddress, channelsReferenceTag,
  channelsStripQuoted, dmsAuthorizeUrl, dmsOAuthConfig, dmsPkceChallenge, dmsPkceVerifier, dmsSyncDue, normalizeChannelsInboundEmail,
  ChannelsPostmarkInboundSchema, signDmsOAuthState, slackIntakeRequestText, slackMentionText, splitGraphFolderId, verifyDmsOAuthState,
  verifySlackSignature,
} from '../src/modules/channels.js';
import type { Citation } from '@edura/shared';

process.env.SESSION_SECRET ??= 'unit-test-secret';

describe('slack signing (v0)', () => {
  const secret = '8f742231b10e8888abcd99yyyzzz85a5';
  const body = Buffer.from('token=x&team_id=T1&command=%2Fweather');
  const ts = '1531420618';
  const sig = `v0=${createHmac('sha256', secret).update(`v0:${ts}:${body.toString()}`).digest('hex')}`;
  const now = Number(ts) * 1000;

  it('accepts a valid signature within five minutes', () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: sig, rawBody: body, now: now + 299_000 })).toEqual({ ok: true });
  });
  it('rejects stale timestamps, tampered bodies and missing headers', () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: sig, rawBody: body, now: now + 301_000 })).toEqual({ ok: false, reason: 'stale' });
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: sig, rawBody: Buffer.from('token=y'), now })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySlackSignature({ signingSecret: 'other', timestamp: ts, signature: sig, rawBody: body, now })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySlackSignature({ signingSecret: secret, timestamp: undefined, signature: sig, rawBody: body, now })).toEqual({ ok: false, reason: 'missing' });
    expect(verifySlackSignature({ signingSecret: secret, timestamp: 'abc', signature: sig, rawBody: body, now })).toEqual({ ok: false, reason: 'missing' });
  });
});

describe('slack text', () => {
  it('strips mentions and detects intake requests', () => {
    const t = slackMentionText('<@U0BOT> request: review the <https://x.example/nda|NDA> &amp; reply');
    expect(t).toBe('request: review the NDA (https://x.example/nda) & reply');
    expect(slackIntakeRequestText(t)).toBe('review the NDA (https://x.example/nda) & reply');
    expect(slackIntakeRequestText('what is a request?')).toBeNull();
    expect(slackIntakeRequestText('Intake:   ')).toBeNull();
  });

  it('turns citation markers into links, escapes text and lists sources', () => {
    const citations: Citation[] = [
      { index: 1, target: { kind: 'source', sourceId: 'web', title: 'UCC 2-615', url: 'https://law.example/ucc', snippetId: 's1' }, quote: 'q', verification: 'verified' },
      { index: 2, target: { kind: 'file', fileId: 'f', fileName: 'MSA.pdf', chunkId: 'c', page: 4 }, quote: 'q', verification: 'verified' },
    ];
    const out = assistAnswerToSlack('## Answer\n**Force majeure** excuses <performance> [[c:1]] and the MSA agrees [[c:2]]. See [guide](https://g.example/x).', citations, 'https://app.example/t/1');
    expect(out).toContain('*Answer*');
    expect(out).toContain('*Force majeure* excuses &lt;performance&gt; <https://law.example/ucc|[1]>');
    expect(out).toContain('<https://app.example/t/1|[2]>');
    expect(out).toContain('<https://g.example/x|guide>');
    expect(out).toContain('[2] <https://app.example/t/1|MSA.pdf, p. 4>');
    expect(out).toContain('<https://app.example/t/1|Open in Edura>');
    expect(assistAnswerToSlack('x'.repeat(10_000), [], 'https://a.example/t/1').length).toBeLessThanOrEqual(3800);
  });
});

describe('inbound email parsing', () => {
  it('parses addresses, message ids, reference tags and subjects', () => {
    expect(channelsParseAddress('"Pat Q. Client" <Pat@Client.Example.com>')).toEqual({ name: 'Pat Q. Client', email: 'pat@client.example.com' });
    expect(channelsParseAddress('pat@client.example.com')).toEqual({ name: '', email: 'pat@client.example.com' });
    expect(channelsMessageIds('<A@x.com> <b@y.com>\n <A@x.com>')).toEqual(['a@x.com', 'b@y.com']);
    expect(channelsReferenceTag('Re: [req-0042] NDA')).toBe('REQ-0042');
    expect(channelsReferenceTag('NDA')).toBeNull();
    expect(channelsCleanSubject('RE: Fwd: [REQ-0042]  Supplier NDA')).toBe('Supplier NDA');
  });

  it('strips quoted history from replies', () => {
    expect(channelsStripQuoted('Sounds good.\n\nOn Tue, 3 Mar 2026 at 10:00, Legal <l@x.com> wrote:\n> earlier')).toBe('Sounds good.');
    expect(channelsStripQuoted('Line 1\n> quoted\n> more')).toBe('Line 1');
  });

  it('normalizes a Postmark payload and decodes attachments', () => {
    const p = ChannelsPostmarkInboundSchema.parse({
      From: 'Pat <pat@client.example.com>', FromFull: { Email: 'Pat@Client.example.com', Name: 'Pat' }, To: 'in@x.com', Subject: 'Hi',
      TextBody: 'New text\n\nOn Mon, Legal wrote:\n> old', Headers: [{ Name: 'Message-ID', Value: '<M1@client.example.com>' }, { Name: 'In-Reply-To', Value: '<edura.1@x.com>' }],
      Attachments: [{ Name: '../evil/nda.txt', Content: Buffer.from('hello').toString('base64'), ContentType: 'text/plain' }],
    });
    const e = normalizeChannelsInboundEmail(p);
    expect(e).toMatchObject({ fromEmail: 'pat@client.example.com', fromName: 'Pat', messageId: 'm1@client.example.com', inReplyTo: ['edura.1@x.com'], text: 'New text' });
    expect(e.attachments[0]).toMatchObject({ name: 'nda.txt' });
    expect(e.attachments[0]!.content.toString()).toBe('hello');
  });

  it('reads the webhook secret from basic auth or the header', () => {
    expect(channelsInboundSecret({ authorization: `Basic ${Buffer.from('postmark:s3cret:x').toString('base64')}` })).toBe('s3cret:x');
    expect(channelsInboundSecret({ 'x-edura-inbound-secret': 'h' })).toBe('h');
    expect(channelsInboundSecret({ authorization: 'Bearer x' })).toBeNull();
  });
});

describe('dms oauth helpers', () => {
  it('signs and verifies a short-lived state bound to user, workspace and provider', () => {
    const { state, nonce } = signDmsOAuthState({ workspaceId: 'w1', userId: 'u1', provider: 'google_drive', now: 1_000_000 });
    expect(verifyDmsOAuthState(state, 1_000_000 + 60_000)).toMatchObject({ w: 'w1', u: 'u1', p: 'google_drive', n: nonce });
    expect(verifyDmsOAuthState(state, 1_000_000 + 700_000)).toBeNull(); // expired
    const [body, sig] = state.split('.');
    const forged = Buffer.from(JSON.stringify({ w: 'w2', u: 'u1', p: 'google_drive', n: nonce, exp: 9e9 })).toString('base64url');
    expect(verifyDmsOAuthState(`${forged}.${sig}`)).toBeNull();
    expect(verifyDmsOAuthState(`${body}.x${sig}`)).toBeNull();
  });

  it('derives a PKCE verifier from the nonce and builds the authorize URL', () => {
    process.env.GOOGLE_CLIENT_ID = 'cid';
    process.env.GOOGLE_CLIENT_SECRET = 'cs';
    const cfg = dmsOAuthConfig('google_drive');
    expect(cfg.configured).toBe(true);
    const v = dmsPkceVerifier('n1');
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const u = new URL(dmsAuthorizeUrl(cfg, { state: 's', nonce: 'n1', redirectUri: 'https://app.example/cb' }));
    expect(u.searchParams.get('code_challenge')).toBe(dmsPkceChallenge(v));
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.readonly');
    delete process.env.MS_CLIENT_ID;
    expect(dmsOAuthConfig('sharepoint').configured).toBe(false);
  });

  it('splits Graph folder ids and decides when a sync is due', () => {
    expect(splitGraphFolderId('b!drive|ITEM1')).toEqual({ driveId: 'b!drive', itemId: 'ITEM1' });
    expect(splitGraphFolderId('nope')).toBeNull();
    const now = new Date('2026-11-11T12:00:00Z');
    expect(dmsSyncDue({ schedule: 'manual', lastSyncAt: null }, now)).toBe(false);
    expect(dmsSyncDue({ schedule: 'hourly', lastSyncAt: null }, now)).toBe(true);
    expect(dmsSyncDue({ schedule: 'hourly', lastSyncAt: new Date('2026-11-11T11:30:00Z') }, now)).toBe(false);
    expect(dmsSyncDue({ schedule: 'daily', lastSyncAt: new Date('2026-11-10T11:59:00Z') }, now)).toBe(true);
  });
});
