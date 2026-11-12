// Phase 11 — B2: forwards a /.well-known OAuth metadata request to the API with the caller's origin.
const API = process.env.API_URL ?? 'http://localhost:4000';

export async function proxyWellKnown(req: Request, doc: string, params: Promise<{ path?: string[] }>): Promise<Response> {
  const { path = [] } = await params;
  const url = new URL(req.url);
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? url.host;
  const proto = req.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '');
  const suffix = path.map(encodeURIComponent).join('/');
  try {
    const res = await fetch(`${API}/.well-known/${doc}${suffix ? `/${suffix}` : ''}`, {
      headers: { 'x-forwarded-host': host, 'x-forwarded-proto': proto, accept: 'application/json' },
      cache: 'no-store',
    });
    return new Response(await res.text(), {
      status: res.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' },
    });
  } catch {
    return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
  }
}
