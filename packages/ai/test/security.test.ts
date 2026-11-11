// Phase 5 — security library: DLP detectors and redaction, SigV4, key providers (against local fakes), SIEM helpers.
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyDlpToRequest, previewDlp, type DlpPolicy } from '../src/security/filter.js';
import { DlpTokenizer, ibanValid, luhnValid, redactText, scanText } from '../src/security/dlp.js';
import { signV4 } from '../src/security/keys/sigv4.js';
import { AwsKmsProvider, KeyProviderError, VaultTransitProvider } from '../src/security/keys/providers.js';
import { periodBounds, limitRatio } from '../src/security/usage.js';
import { signWebhook, siemBackoffMs } from '../src/security/siem.js';
import { assertEndpoint } from '../src/security/common.js';
import type { ChatRequest } from '../src/llm/types.js';
import { startFakeKms, startFakeVault, type FakeKms, type FakeVault } from '../../../apps/api/test/fakes/kms.js';

const ALL = ['email', 'phone', 'card', 'iban', 'us_ssn', 'uk_ni', 'passport'] as const;
const policy = (mode: DlpPolicy['mode'], extra: Partial<DlpPolicy> = {}): DlpPolicy => ({
  mode, detectors: [...ALL], customPatterns: [], allowList: [], scope: { prompts: true, uploads: false, exports: false, sources: false }, ...extra,
});
const kinds = (text: string, p = policy('redact')) => scanText(text, p).map((m) => m.detector);

describe('DLP detectors', () => {
  it('checksums: Luhn and IBAN mod-97', () => {
    expect(luhnValid('4111111111111111')).toBe(true);
    expect(luhnValid('4111111111111112')).toBe(false);
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('GB82 WEST 1234 5698 7654 33')).toBe(false);
    expect(ibanValid('DE89370400440532013000')).toBe(true);
    expect(ibanValid('DE8937040044053201300')).toBe(false); // wrong length for DE
  });

  it('finds each kind and ignores look-alikes', () => {
    expect(kinds('Write to jane.doe@example.co.uk today')).toEqual(['email']);
    expect(kinds('Card 4111 1111 1111 1111 expires')).toEqual(['card']);
    expect(kinds('Card 4111 1111 1111 1112 expires')).toEqual([]);
    expect(kinds('Pay to GB82 WEST 1234 5698 7654 32 please')).toEqual(['iban']);
    expect(kinds('SSN 123-45-6789')).toEqual(['us_ssn']);
    expect(kinds('id 000-12-3456 and 666-12-3456 and 900-12-3456')).toEqual([]);
    expect(kinds('her ssn: 123456789')).toEqual(['us_ssn']);
    expect(kinds('order 123456789')).toEqual([]);
    expect(kinds('NI number AB 12 34 56 C')).toEqual(['uk_ni']);
    expect(kinds('NI number GB 12 34 56 C')).toEqual([]);
    expect(kinds('Passport No: 123456789 issued')).toEqual(['passport']);
    expect(kinds('Passport office in Leeds')).toEqual([]);
    expect(kinds('Call +44 20 7946 0958 or (212) 555-0199')).toEqual(['phone', 'phone']);
    expect(kinds('Tel: 020 7946 0958')).toEqual(['phone']);
    expect(kinds('Clause 12.3.4 dated 2024-01-15, invoice 2024 1234')).toEqual([]);
  });

  it('supports custom patterns and an allow list', () => {
    const p = policy('redact', { customPatterns: [{ name: 'matter id', pattern: 'MAT-\\d{6}' }], allowList: ['@firm.example', 'info@other.example'] });
    const r = scanText('See MAT-123456; mail ann@firm.example, info@other.example and bob@client.example', p);
    expect(r.map((m) => m.detector)).toEqual(['custom:matter id', 'email']);
    expect(r[1]!.value).toBe('bob@client.example');
    expect(redactText('MAT-123456', p).text).toBe('[MATTER_ID_1]');
  });

  it('redacts with stable tokens, consistent within a request', () => {
    const tk = new DlpTokenizer();
    const a = redactText('Email jane@example.com and JANE@example.com, then bob@example.com', policy('redact'), tk).text;
    const b = redactText('Reply to bob@example.com', policy('redact'), tk).text;
    expect(a).toBe('Email [EMAIL_1] and [EMAIL_1], then [EMAIL_2]');
    expect(b).toBe('Reply to [EMAIL_2]');
    expect(tk.counts).toEqual({ email: 4 });
  });

  it('previews outcomes per mode', () => {
    const t = 'card 4111 1111 1111 1111';
    expect(previewDlp(t, policy('warn'))).toMatchObject({ outcome: 'warn', output: t, total: 1 });
    expect(previewDlp(t, policy('redact'))).toMatchObject({ outcome: 'redact', output: 'card [CARD_1]' });
    expect(previewDlp(t, policy('block'))).toMatchObject({ outcome: 'block', output: '' });
    expect(previewDlp('nothing here', policy('block'))).toMatchObject({ outcome: 'allow', total: 0 });
  });
});

describe('DLP on a model request', () => {
  const req = (content: ChatRequest['messages'][number]['content']): ChatRequest => ({
    task: 'assist', tier: 'fast', model: 'm', system: 'Contact support@edura.example', messages: [{ role: 'user', content }],
  });
  const src = '<source cite="c:1" title="Lease">\nTenant: pat@client.example, tel +44 20 7946 0958\n</source>';

  it('redact mode: user text redacted, source passages untouched (citations still match)', () => {
    const r = applyDlpToRequest(req(`Email pat@client.example about this:\n${src}`), policy('redact'));
    expect(r.req.messages[0]!.content).toBe(`Email [EMAIL_1] about this:\n${src}`);
    expect(r.userCounts).toEqual({ email: 1 });
    expect(r.sourceCounts).toEqual({});
    expect(r.req.system).toBe('Contact support@edura.example');
  });

  it('stricter option redacts sources too, with the same tokens as the prompt', () => {
    const r = applyDlpToRequest(req(`Email pat@client.example\n${src}`), policy('redact', { scope: { prompts: true, uploads: false, exports: false, sources: true } }));
    expect(r.req.messages[0]!.content).toContain('Email [EMAIL_1]');
    expect(r.req.messages[0]!.content).toContain('Tenant: [EMAIL_1], tel [PHONE_1]');
    expect(r.sourceCounts).toEqual({ email: 1, phone: 1 });
  });

  it('block mode counts user hits (the filter then refuses) and redacts sources and tool results', () => {
    const r = applyDlpToRequest(req([
      { type: 'text', text: `Summarise\n${src}` },
      { type: 'tool_result', tool_use_id: 't1', content: 'Found SSN 123-45-6789' },
    ]), policy('block'));
    expect(r.userCounts).toEqual({});
    const blocks = r.req.messages[0]!.content as { type: string; text?: string; content?: string }[];
    expect(blocks[0]!.text).toContain('Tenant: [EMAIL_1]');
    expect(blocks[1]!.content).toBe('Found SSN [SSN_1]');
    const r2 = applyDlpToRequest(req('my card is 4111111111111111'), policy('block'));
    expect(r2.userCounts).toEqual({ card: 1 });
  });

  it('warn mode never changes the request', () => {
    const q = req('Email pat@client.example');
    const r = applyDlpToRequest(q, policy('warn'));
    expect(r.req).toBe(q);
    expect(r.userCounts).toEqual({ email: 1 });
  });
});

describe('AWS SigV4', () => {
  it('matches the AWS test-suite get-vanilla vector', () => {
    const h = signV4({
      method: 'GET', url: 'https://example.amazonaws.com/', headers: {}, body: '', region: 'us-east-1', service: 'service',
      credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
      date: new Date('2015-08-30T12:36:00Z'),
    });
    expect(h.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  });
});

describe('key providers (local fakes)', () => {
  let vault: FakeVault;
  let kms: FakeKms;
  beforeAll(async () => { vault = await startFakeVault(); kms = await startFakeKms(); });
  afterAll(async () => { await vault?.close(); await kms?.close(); });
  const dek = Buffer.alloc(32, 7);

  it('Vault Transit: wrap, unwrap, rewrap after rotation; revocation is reported as revoked', async () => {
    vault.createKey('edura-ws');
    const p = new VaultTransitProvider({ provider: 'vault_transit', address: vault.url, token: vault.token, keyName: 'edura-ws' });
    const w = await p.wrap(dek, 'ws-1');
    expect(w).toMatch(/^vault:v1:/);
    expect((await p.unwrap(w, 'ws-1')).equals(dek)).toBe(true);
    await expect(p.unwrap(w, 'ws-2')).rejects.toMatchObject({ revoked: true }); // context bound
    vault.rotate('edura-ws');
    const w2 = await p.rewrap(w, 'ws-1');
    expect(w2).toMatch(/^vault:v2:/);
    expect((await p.unwrap(w2, 'ws-1')).equals(dek)).toBe(true);
    vault.revokeToken();
    const e = await p.unwrap(w2, 'ws-1').catch((x) => x);
    expect(e).toBeInstanceOf(KeyProviderError);
    expect(e.revoked).toBe(true);
    expect(e.message).not.toContain(vault.token);
    vault.restoreToken();
    vault.setDown(true);
    await expect(p.unwrap(w2, 'ws-1')).rejects.toMatchObject({ revoked: false });
    vault.setDown(false);
  });

  it('AWS KMS: SigV4-signed Encrypt/Decrypt/ReEncrypt; a disabled key is revoked; bad credentials fail', async () => {
    const arn = kms.createKey('1234abcd-12ab-34cd-56ef-1234567890ab');
    const s = { provider: 'aws_kms' as const, region: kms.region, keyId: arn, accessKeyId: kms.accessKeyId, secretAccessKey: kms.secretAccessKey, endpoint: kms.url };
    const p = new AwsKmsProvider(s);
    const w = await p.wrap(dek, 'ws-1');
    expect((await p.unwrap(w, 'ws-1')).equals(dek)).toBe(true);
    kms.rotate('1234abcd-12ab-34cd-56ef-1234567890ab');
    const w2 = await p.rewrap(w, 'ws-1');
    expect((await p.unwrap(w2, 'ws-1')).equals(dek)).toBe(true);
    expect(kms.calls).toEqual(['Encrypt', 'Decrypt', 'ReEncrypt', 'Decrypt']);
    kms.disableKey('1234abcd-12ab-34cd-56ef-1234567890ab');
    await expect(p.unwrap(w2, 'ws-1')).rejects.toMatchObject({ revoked: true, message: expect.stringContaining('DisabledException') });
    kms.enableKey('1234abcd-12ab-34cd-56ef-1234567890ab');
    const wrong = new AwsKmsProvider({ ...s, secretAccessKey: 'nope' });
    await expect(wrong.unwrap(w2, 'ws-1')).rejects.toThrow(/InvalidSignatureException/);
  });

  it('refuses plain http to non-loopback hosts', () => {
    expect(() => assertEndpoint('http://vault.example:8200', 'Vault')).toThrow(/https/);
    expect(() => assertEndpoint('https://user:pw@vault.example', 'Vault')).toThrow(/credentials/);
    expect(assertEndpoint('http://127.0.0.1:8200', 'Vault').port).toBe('8200');
  });
});

describe('SIEM and usage helpers', () => {
  it('signs webhooks as t=…,v1=HMAC(t.body)', () => {
    const s = signWebhook('k', '{"a":1}', 1700000000);
    expect(s).toBe(`t=1700000000,v1=${createHmac('sha256', 'k').update('1700000000.{"a":1}').digest('hex')}`);
  });
  it('backs off exponentially up to an hour', () => {
    expect(siemBackoffMs(1)).toBe(30_000);
    expect(siemBackoffMs(3)).toBe(120_000);
    expect(siemBackoffMs(20)).toBe(3_600_000);
  });
  it('computes UTC periods and limit ratios', () => {
    const now = new Date('2026-11-11T15:00:00Z');
    expect(periodBounds('day', now)).toMatchObject({ key: '2026-11-11', resetAt: new Date('2026-11-12T00:00:00Z') });
    expect(periodBounds('month', now)).toMatchObject({ key: '2026-11', start: new Date('2026-11-01T00:00:00Z'), resetAt: new Date('2026-12-01T00:00:00Z') });
    expect(limitRatio({ maxTokens: 1000, maxCostUsd: '2.0000' }, { tokens: 500, costUsd: 3 })).toBe(1.5);
    expect(limitRatio({ maxTokens: null, maxCostUsd: null }, { tokens: 5, costUsd: 5 })).toBe(0);
  });
});
