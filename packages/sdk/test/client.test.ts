import { describe, expect, it } from 'vitest';
import { EduraApiError, EduraClient, type AssistStreamEvent } from '../src/index.js';

const KEY = 'edk_live_ab12cd34_' + 'x'.repeat(43);

interface Call { url: URL; init: RequestInit }
function fakeFetch(handler: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: URL | string, init: RequestInit = {}) => {
    const c = { url: new URL(String(url)), init };
    calls.push(c);
    return handler(c);
  }) as typeof fetch;
  return { f, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('EduraClient', () => {
  it('requires an Edura key', () => {
    expect(() => new EduraClient({ apiKey: 'sk_test' })).toThrow(/edk_live/);
  });

  it('sends the bearer key, unwraps lists and records rate-limit headers', async () => {
    const { f, calls } = fakeFetch(() => json(200, { data: [{ id: 'p1', name: 'A' }] }, { 'x-ratelimit-limit': '120', 'x-ratelimit-remaining': '119', 'x-ratelimit-reset': '1700000000' }));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'https://edura.example/api/', fetch: f });
    expect(await c.projects.list()).toEqual([{ id: 'p1', name: 'A' }]);
    expect(calls[0]!.url.href).toBe('https://edura.example/api/v1/projects');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(c.lastRateLimit).toEqual({ limit: 120, remaining: 119, reset: 1700000000 });
  });

  it('builds queries and JSON bodies', async () => {
    const { f, calls } = fakeFetch(() => json(200, { data: [], nextCursor: 'c2' }));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: f });
    await c.events.list({ after: 'c1', types: ['file.ready', 'chronology.ready'], limit: 10 });
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ after: 'c1', types: 'file.ready,chronology.ready', limit: '10' });
    await c.threads.ask('t1', { content: 'Hi' });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ content: 'Hi', stream: false });
    expect(calls[1]!.init.method).toBe('POST');
  });

  it('throws EduraApiError with the public error shape', async () => {
    const { f } = fakeFetch(() => json(403, { error: { type: 'permission_denied', message: 'This API key does not have the grids scope' } }));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: f });
    const err = await c.grids.get('g1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EduraApiError);
    expect(err).toMatchObject({ status: 403, type: 'permission_denied', message: 'This API key does not have the grids scope' });
  });

  it('retries a 429 after Retry-After, then gives up', async () => {
    let n = 0;
    const { f, calls } = fakeFetch(() => (++n <= 1 ? json(429, { error: { type: 'rate_limited', message: 'slow down' } }, { 'retry-after': '0' }) : json(200, { user: { id: 'u' } })));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: f });
    expect((await c.me()).user.id).toBe('u');
    expect(calls).toHaveLength(2);
    const always = fakeFetch(() => json(429, { error: { type: 'rate_limited', message: 'slow down' } }, { 'retry-after': '0' }));
    const c2 = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: always.f, maxRetries: 1 });
    await expect(c2.me()).rejects.toMatchObject({ status: 429, type: 'rate_limited', retryAfter: 0 });
    expect(always.calls).toHaveLength(2);
  });

  it('uploads multipart files', async () => {
    const { f, calls } = fakeFetch(() => json(201, { data: [{ id: 'f1' }] }));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: f });
    await c.files.upload('p1', [{ name: 'a.txt', data: 'hello', type: 'text/plain' }, { name: 'b.txt', data: new Uint8Array([104, 105]) }]);
    const form = calls[0]!.init.body as FormData;
    expect(form.getAll('files').map((x) => (x as File).name)).toEqual(['a.txt', 'b.txt']);
    expect(await (form.get('files') as File).text()).toBe('hello');
  });

  it('streams Assist answers as typed events', async () => {
    const frames = [
      { type: 'message.start', messageId: 'm1' }, { type: 'text.delta', text: 'The term ' }, { type: 'text.delta', text: 'is 24 months.' },
      { type: 'message.done', message: { id: 'm1', role: 'assistant', content: 'The term is 24 months.', citations: [] } },
    ];
    const bytes = new TextEncoder().encode(frames.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + ': ping\n\n');
    // Split mid-frame to exercise buffering.
    const body = new ReadableStream<Uint8Array>({ start(ctrl) { ctrl.enqueue(bytes.slice(0, 17)); ctrl.enqueue(bytes.slice(17)); ctrl.close(); } });
    const { f, calls } = fakeFetch(() => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: f });
    const got: AssistStreamEvent[] = [];
    for await (const e of c.threads.stream('t1', { content: 'Term?' })) got.push(e);
    expect(got.map((e) => e.type)).toEqual(['message.start', 'text.delta', 'text.delta', 'message.done']);
    expect(JSON.parse(String(calls[0]!.init.body)).stream).toBe(true);
  });

  it('drains events page by page', async () => {
    const pages = [
      { data: Array.from({ length: 200 }, (_, i) => ({ id: `e${i}` })), nextCursor: 'c1' },
      { data: [{ id: 'e200' }], nextCursor: 'c2' },
    ];
    let i = 0;
    const { f, calls } = fakeFetch(() => json(200, pages[i++]));
    const c = new EduraClient({ apiKey: KEY, baseUrl: 'http://x/api', fetch: f });
    const seen: string[] = [];
    const cursor = await c.events.drain(null, (e) => { seen.push(e.id); });
    expect(seen).toHaveLength(201);
    expect(cursor).toBe('c2');
    expect(calls[1]!.url.searchParams.get('after')).toBe('c1');
  });
});
