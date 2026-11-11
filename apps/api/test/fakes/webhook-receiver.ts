// Fake Standard Webhooks receiver: verifies `webhook-signature` against one or more secrets, records deliveries,
// and can be told to fail. Node built-ins only.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sendJson, startFake, type FakeServer } from './http.js';

export interface ReceivedWebhook {
  id: string;
  timestamp: number;
  signatures: string[];
  /** Which configured secrets produced a matching signature. */
  validFor: string[];
  body: Record<string, unknown>;
  raw: string;
}

export interface FakeWebhookReceiver extends FakeServer {
  received: ReceivedWebhook[];
  /** Secrets to verify against (set after the endpoint is created). */
  secrets: string[];
  /** The next `n` requests answer `status` (with a large body to test truncation). */
  failNext(n: number, status?: number): void;
}

export function verifyStandard(secret: string, id: string, ts: string, raw: string, signatureHeader: string): boolean {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();
  return signatureHeader.split(' ').some((part) => {
    const [v, sig] = part.split(',');
    if (v !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

export async function startWebhookReceiver(): Promise<FakeWebhookReceiver> {
  const received: ReceivedWebhook[] = [];
  const state = { failures: 0, status: 500 };
  const self = { secrets: [] as string[] };
  const srv = await startFake((req, res) => {
    if (state.failures > 0) {
      state.failures--;
      res.writeHead(state.status, { 'Content-Type': 'text/plain' });
      res.end('x'.repeat(5000));
      return;
    }
    const id = String(req.headers['webhook-id'] ?? '');
    const ts = String(req.headers['webhook-timestamp'] ?? '');
    const sig = String(req.headers['webhook-signature'] ?? '');
    const raw = req.body.toString('utf8');
    const validFor = self.secrets.filter((s) => verifyStandard(s, id, ts, raw, sig));
    if (!validFor.length || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return sendJson(res, 401, { error: 'bad signature' });
    received.push({ id, timestamp: Number(ts), signatures: sig.split(' '), validFor, body: JSON.parse(raw), raw });
    sendJson(res, 200, { ok: true });
  });
  const out = Object.assign(srv, {
    received,
    failNext(n: number, status = 500) { state.failures = n; state.status = status; },
  });
  Object.defineProperty(out, 'secrets', { get: () => self.secrets, set: (v: string[]) => { self.secrets = v; }, enumerable: true });
  return out as FakeWebhookReceiver;
}
