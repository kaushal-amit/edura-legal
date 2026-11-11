import { describe, expect, it } from 'vitest';
import { signWebhook, verifyWebhook, WebhookVerificationError } from '../src/index.js';

// Test vector from the Standard Webhooks specification.
const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const ID = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
const TS = 1614265330;
const BODY = '{"test": 2432232314}';
const SIG = 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=';
const NOW = TS * 1000;

describe('verifyWebhook', () => {
  it('accepts the specification test vector and signs identically', async () => {
    expect(await signWebhook(SECRET, ID, TS, BODY)).toBe(SIG);
    const ev = await verifyWebhook(BODY, { 'webhook-id': ID, 'webhook-timestamp': String(TS), 'webhook-signature': SIG }, SECRET, { now: NOW });
    expect(ev).toEqual({ test: 2432232314 });
  });

  it('accepts either signature during a rotation, and Headers objects', async () => {
    const other = 'whsec_' + btoa('another secret of 32 bytes......');
    const headers = new Headers({ 'webhook-id': ID, 'webhook-timestamp': String(TS), 'webhook-signature': `${await signWebhook(other, ID, TS, BODY)} ${SIG}` });
    await expect(verifyWebhook(new TextEncoder().encode(BODY), headers, SECRET, { now: NOW })).resolves.toBeTruthy();
    await expect(verifyWebhook(BODY, headers, other, { now: NOW })).resolves.toBeTruthy();
  });

  it('rejects tampered bodies, wrong secrets, stale timestamps and missing headers', async () => {
    const h = { 'webhook-id': ID, 'webhook-timestamp': String(TS), 'webhook-signature': SIG };
    await expect(verifyWebhook(BODY.replace('2', '3'), h, SECRET, { now: NOW })).rejects.toBeInstanceOf(WebhookVerificationError);
    await expect(verifyWebhook(BODY, h, 'whsec_' + btoa('wrong'), { now: NOW })).rejects.toThrow(/No matching/);
    await expect(verifyWebhook(BODY, h, SECRET, { now: NOW + 301_000 })).rejects.toThrow(/tolerance/);
    await expect(verifyWebhook(BODY, { 'webhook-id': ID }, SECRET, { now: NOW })).rejects.toThrow(/Missing/);
    await expect(verifyWebhook(BODY, { ...h, 'webhook-id': 'msg_other' }, SECRET, { now: NOW })).rejects.toThrow(/No matching/);
  });
});
