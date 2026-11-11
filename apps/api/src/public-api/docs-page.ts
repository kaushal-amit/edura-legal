// A self-contained, script-free HTML reference for /api/v1 rendered from the OpenAPI document (no CDN, CSP-friendly).
type Json = Record<string, unknown>;

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Minimal inline markdown: `code`. */
const md = (s: unknown): string => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

function schemaRef(schema: unknown): string {
  const s = schema as Json | undefined;
  if (!s) return '';
  if (typeof s.$ref === 'string') { const id = s.$ref.split('/').pop()!; return `<a href="#schema-${slug(id)}">${esc(id)}</a>`; }
  if (s.type === 'object' && (s.properties as Json | undefined)?.data) {
    const items = ((s.properties as Json).data as Json).items;
    return `{ data: ${schemaRef(items)}[] }`;
  }
  return esc(s.type ?? 'object');
}

export function renderDocsPage(doc: Json): string {
  const info = doc.info as Json;
  const server = ((doc.servers as Json[])?.[0]?.url as string) ?? '/api';
  const paths = doc.paths as Record<string, Record<string, Json>>;
  const schemas = (doc.components as Json).schemas as Record<string, Json>;
  const byTag = new Map<string, { method: string; path: string; op: Json }[]>();
  for (const [path, ops] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const tag = ((op.tags as string[]) ?? ['Other'])[0]!;
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag)!.push({ method, path, op });
    }
  }
  const nav = [...byTag.keys()].map((t) => `<a href="#tag-${slug(t)}">${esc(t)}</a>`).join('');
  const sections = [...byTag.entries()].map(([tag, ops]) => `
    <section id="tag-${slug(tag)}"><h2>${esc(tag)}</h2>
    ${ops.map(({ method, path, op }) => {
      const okEntry = Object.entries(op.responses as Json).find(([code]) => code.startsWith('2'));
      const ok = okEntry?.[1] as Json | undefined;
      const content = ok?.content as Record<string, Json> | undefined;
      const resp = content?.['application/json']?.schema;
      const body = op.requestBody as Json | undefined;
      const bodyContent = body?.content as Record<string, Json> | undefined;
      const jsonBody = bodyContent?.['application/json']?.schema;
      const multipart = bodyContent?.['multipart/form-data']?.schema as Json | undefined;
      const params = (op.parameters as Json[] | undefined)?.filter((p) => p.in === 'query') ?? [];
      return `<article class="op" id="op-${esc(op.operationId)}">
        <div class="sig"><span class="m m-${method}">${method.toUpperCase()}</span><code>${esc(path)}</code>${op['x-scope'] ? `<span class="scope">${esc(op['x-scope'])}</span>` : ''}</div>
        <p class="sum">${md(op.summary)}</p>
        ${op.description ? `<p class="desc">${md(String(op.description).replace(/\n\nScope: .*$|\n?\nAny valid key\.$/s, ''))}</p>` : ''}
        ${params.length ? `<p class="kv"><b>Query</b> ${params.map((p) => `<code>${esc(p.name)}</code> ${md(p.description)}`).join(' · ')}</p>` : ''}
        ${jsonBody ? `<p class="kv"><b>Body</b> ${schemaRef(jsonBody)} (JSON)</p>` : ''}
        ${multipart ? `<p class="kv"><b>Body</b> multipart/form-data: ${Object.entries(multipart.properties as Json).map(([k, v]) => `<code>${esc(k)}</code> ${md((v as Json).description)}`).join(' · ')}</p>` : ''}
        <p class="kv"><b>Returns</b> ${okEntry?.[0] ?? ''} ${resp ? schemaRef(resp) : '(no body)'}${content?.['text/event-stream'] ? ' or text/event-stream' : ''}</p>
      </article>`;
    }).join('')}
    </section>`).join('');
  const schemaHtml = Object.entries(schemas).map(([id, s]) => `
    <details id="schema-${slug(id)}"><summary>${esc(id)}</summary><pre>${esc(JSON.stringify(s, null, 2))}</pre></details>`).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(info.title)} — v1 reference</title>
<style>
:root{--bg:#fbfaf7;--fg:#1d1b17;--muted:#6b665c;--border:#e4e0d6;--card:#fff;--accent:#7a4b21;--code:#f3f0e8}
@media (prefers-color-scheme:dark){:root{--bg:#161512;--fg:#ece8df;--muted:#a39d90;--border:#33302a;--card:#1f1d19;--accent:#e0a96d;--code:#2a2722}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}
header{padding:32px 24px 8px;max-width:980px;margin:auto}h1{font-family:Georgia,serif;font-weight:500;font-size:30px;margin:0 0 8px}
main{max-width:980px;margin:auto;padding:0 24px 64px}nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}nav a{border:1px solid var(--border);border-radius:999px;padding:2px 10px;color:var(--fg);text-decoration:none;font-size:13px}
h2{font-family:Georgia,serif;font-weight:500;font-size:22px;margin:36px 0 12px}code{background:var(--code);border-radius:4px;padding:1px 5px;font:12.5px ui-monospace,SFMono-Regular,Consolas,monospace}
.op{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:14px 16px;margin:10px 0}.sig{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.m{font:600 11px ui-monospace,monospace;padding:2px 7px;border-radius:4px;color:#fff}.m-get{background:#2f6f4f}.m-post{background:#7a4b21}.m-patch{background:#5b4a8a}.m-delete{background:#9b2c2c}
.scope{margin-left:auto;font-size:12px;color:var(--accent)}.sum{margin:8px 0 2px;font-weight:500}.desc,.kv{margin:4px 0;color:var(--muted)}.kv b{color:var(--fg);font-weight:500;margin-right:4px}
pre{background:var(--code);padding:12px;border-radius:6px;overflow:auto;font-size:12px}details{border-bottom:1px solid var(--border);padding:6px 0}summary{cursor:pointer;font-weight:500}a{color:var(--accent)}
.box{background:var(--card);border:1px solid var(--border);border-radius:8px;padding:14px 18px}
</style></head><body>
<header><h1>${esc(info.title)}</h1><p>${md(info.description)}</p>
<p>Base URL <code>${esc(server)}</code> · Version ${esc(info.version)} · <a href="openapi.json">openapi.json</a></p><nav>${nav}<a href="#webhooks">Webhooks</a><a href="#schemas">Schemas</a></nav></header>
<main>
<div class="box"><b>Quick start</b><pre>curl ${esc(server)}/v1/me -H "Authorization: Bearer $EDURA_API_KEY"</pre>
Every response carries <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code> and <code>X-RateLimit-Reset</code>; over the limit you get <code>429</code> with <code>Retry-After</code>. Errors: <code>{"error":{"type":"not_found","message":"…"}}</code>.</div>
${sections}
<section id="webhooks"><h2>Webhooks</h2><div class="box">
Configure endpoints in Settings → Webhooks. Each delivery is a <code>POST</code> of an <a href="#schema-event">Event</a> with Standard Webhooks headers:
<code>webhook-id</code> (the event id: use it to de-duplicate), <code>webhook-timestamp</code> (Unix seconds) and <code>webhook-signature</code>
(<code>v1,&lt;base64 HMAC-SHA256(secret, id + "." + timestamp + "." + body)&gt;</code>; the key is the base64-decoded part after <code>whsec_</code>; during a secret rotation two signatures are sent, space-separated).
Reject timestamps more than 5 minutes old. Answer 2xx within 15 seconds; failures are retried with exponential backoff (5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h) and then marked dead (replayable from Settings).
<pre>import { verifyWebhook } from '@edura/sdk';
const event = verifyWebhook(rawBody, request.headers, process.env.EDURA_WEBHOOK_SECRET); // throws if invalid</pre>
Event types: ${Object.keys((doc.webhooks as Json) ?? {}).map((t) => `<code>${esc(t)}</code>`).join(' ')}</div></section>
<section id="schemas"><h2>Schemas</h2>${schemaHtml}</section>
</main></body></html>`;
}
