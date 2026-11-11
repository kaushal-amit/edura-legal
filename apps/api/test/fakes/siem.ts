// Fake SIEM endpoints: a signed webhook receiver, Splunk HEC, Datadog Logs intake, and Microsoft Sentinel's
// Logs Ingestion API with an Entra client-credentials token endpoint. Node built-ins only.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sendJson, startFake, type FakeRequest, type FakeServer } from './http.js';

export interface FakeSiem extends FakeServer {
  webhookSecret: string;
  hecToken: string;
  ddApiKey: string;
  sentinel: { tenantId: string; clientId: string; clientSecret: string; dcr: string; stream: string };
  /** Events accepted, by destination kind. */
  received: Record<'webhook' | 'splunk_hec' | 'datadog' | 'sentinel', Record<string, unknown>[]>;
  requests: { path: string; status: number }[];
  /** The next `n` requests to that kind fail with `status`. */
  failNext(kind: 'webhook' | 'splunk_hec' | 'datadog' | 'sentinel', n: number, status?: number): void;
  tokensIssued: number;
}

function verifyWebhook(secret: string, req: FakeRequest): boolean {
  const sig = String(req.headers['x-edura-signature'] ?? '');
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(sig);
  if (!m) return false;
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${m[1]}.${req.body.toString('utf8')}`).digest();
  const got = Buffer.from(m[2]!, 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export async function startFakeSiem(): Promise<FakeSiem> {
  const webhookSecret = 'whsec_fake_secret_123';
  const hecToken = '11111111-2222-3333-4444-555555555555';
  const ddApiKey = 'dd-fake-api-key';
  const sentinel = { tenantId: 'contoso-tenant', clientId: 'sentinel-app', clientSecret: 'sentinel-secret', dcr: 'dcr-abc123', stream: 'Custom-EduraAudit_CL' };
  const received: FakeSiem['received'] = { webhook: [], splunk_hec: [], datadog: [], sentinel: [] };
  const requests: { path: string; status: number }[] = [];
  const failures: Partial<Record<keyof FakeSiem['received'], { n: number; status: number }>> = {};
  const issued = new Set<string>();
  let tokensIssued = 0;

  const fail = (kind: keyof FakeSiem['received']): number | null => {
    const f = failures[kind];
    if (!f || f.n <= 0) return null;
    f.n--;
    return f.status;
  };
  const send = (res: import('node:http').ServerResponse, path: string, status: number, body: unknown) => {
    requests.push({ path, status });
    if (status === 204) { res.writeHead(204); res.end(); return; }
    sendJson(res, status, body);
  };

  const srv = await startFake((req, res) => {
    const p = req.url.pathname;
    if (req.method === 'POST' && p === '/webhook') {
      if (!verifyWebhook(webhookSecret, req)) return send(res, p, 401, { error: 'bad signature' });
      const f = fail('webhook');
      if (f) return send(res, p, f, { error: 'unavailable' });
      received.webhook.push(...(req.json<{ events: Record<string, unknown>[] }>().events ?? []));
      return send(res, p, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/services/collector/event') {
      if (req.headers.authorization !== `Splunk ${hecToken}`) return send(res, p, 403, { text: 'Invalid token', code: 4 });
      const f = fail('splunk_hec');
      if (f) return send(res, p, f, { text: 'Server is busy', code: 9 });
      for (const line of req.body.toString('utf8').split('\n').filter(Boolean)) received.splunk_hec.push(JSON.parse(line) as Record<string, unknown>);
      return send(res, p, 200, { text: 'Success', code: 0 });
    }
    if (req.method === 'POST' && p === '/api/v2/logs') {
      if (req.headers['dd-api-key'] !== ddApiKey) return send(res, p, 403, { errors: ['Forbidden'] });
      const f = fail('datadog');
      if (f) return send(res, p, f, { errors: ['Too many requests'] });
      received.datadog.push(...req.json<Record<string, unknown>[]>());
      return send(res, p, 202, {});
    }
    if (req.method === 'POST' && p === `/${sentinel.tenantId}/oauth2/v2.0/token`) {
      const f = req.form();
      if (f.get('grant_type') !== 'client_credentials' || f.get('client_id') !== sentinel.clientId || f.get('client_secret') !== sentinel.clientSecret
        || f.get('scope') !== 'https://monitor.azure.com//.default') {
        return send(res, p, 401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
      }
      const token = `fake-entra-token-${++tokensIssued}`;
      issued.add(token);
      return send(res, p, 200, { token_type: 'Bearer', expires_in: 3599, access_token: token });
    }
    if (req.method === 'POST' && p === `/dataCollectionRules/${sentinel.dcr}/streams/${sentinel.stream}`) {
      const tok = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
      if (!tok || !issued.has(tok)) return send(res, p, 401, { error: { code: 'InvalidToken', message: 'Invalid token' } });
      if (req.url.searchParams.get('api-version') !== '2023-01-01') return send(res, p, 400, { error: { message: 'api-version' } });
      const f = fail('sentinel');
      if (f) return send(res, p, f, { error: { message: 'throttled' } });
      received.sentinel.push(...req.json<Record<string, unknown>[]>());
      return send(res, p, 204, null);
    }
    return send(res, p, 404, { error: 'not found' });
  });
  return {
    ...srv, webhookSecret, hecToken, ddApiKey, sentinel, received, requests,
    failNext: (kind, n, status = 503) => { failures[kind] = { n, status }; },
    get tokensIssued() { return tokensIssued; },
  };
}
