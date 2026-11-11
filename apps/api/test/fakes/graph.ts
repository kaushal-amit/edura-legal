// Fake Microsoft identity platform (authorize + token with PKCE) and Graph (me, drive root, followed sites,
// children, folder-scoped delta with nextLink/deltaLink and 410 resync, /content → 302 pre-authenticated URL).
// Phase 5 (agent L): the search API (driveItem), single items, change-notification subscriptions (the endpoint is
// validated with ?validationToken= like Graph does; `notify()` delivers a change or lifecycle notification), and mail
// (/me/messages with $search / conversationId filter, attachments, inbox count).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { bearer, sendBytes, sendJson, startFake, type FakeServer } from './http.js';

export interface FakeGraphItem { id: string; name: string; parentId: string | null; folder: boolean; content: Buffer; version: number; deleted: boolean }

export interface FakeGraph extends FakeServer {
  loginBase: string;
  graphBase: string;
  driveId: string;
  rootId: string;
  items: Map<string, FakeGraphItem>;
  addFolder(name: string, parentId: string): string;
  addFile(name: string, parentId: string, content: string): string;
  updateFile(id: string, content: string): void;
  remove(id: string): void;
  /** Makes the next delta call with a token answer 410 (resync required). */
  expireDeltaTokens(): void;
  downloads: number;
  // Phase 5
  subscriptions: Map<string, FakeGraphSubscription>;
  deletedSubscriptions: string[];
  validations: number;
  notify(subscriptionId: string, opts?: { lifecycleEvent?: string; clientState?: string }): Promise<number>;
  mail: FakeGraphMessage[];
  addMail(m: { conversationId?: string; from: string; to: string; subject: string; body: string; attachments?: Array<{ name: string; contentType: string; content: string }> }): FakeGraphMessage;
}

export interface FakeGraphSubscription {
  id: string; resource: string; changeType: string; notificationUrl: string; lifecycleNotificationUrl: string | null;
  clientState: string; expirationDateTime: string; renewals: number;
}

export interface FakeGraphMessage {
  id: string; conversationId: string; subject: string; from: string; to: string; body: string; receivedDateTime: string;
  attachments: Array<{ id: string; name: string; contentType: string; content: Buffer }>;
}

export async function startFakeGraph(opts: { clientId: string; clientSecret: string; tenant: string; email: string }): Promise<FakeGraph> {
  const driveId = 'b!fakeDrive01';
  const rootId = 'ROOT01';
  const items = new Map<string, FakeGraphItem>([[rootId, { id: rootId, name: 'root', parentId: null, folder: true, content: Buffer.alloc(0), version: 1, deleted: false }]]);
  const log: string[] = [];
  const codes = new Map<string, { challenge: string; redirectUri: string }>();
  const tokens = new Set<string>();
  const refresh = new Set<string>();
  const downloadKeys = new Map<string, string>();
  let tokenEpoch = 0;
  let n = 0;
  const newId = () => `ITEM${(++n).toString().padStart(4, '0')}`;
  const fake: Partial<FakeGraph> & { downloads: number; validations: number } = { downloads: 0, validations: 0 };
  let base = '';
  const subscriptions = new Map<string, FakeGraphSubscription>();
  const deletedSubscriptions: string[] = [];
  const mail: FakeGraphMessage[] = [];
  let mailSeq = 0;
  const validate = async (url: string): Promise<boolean> => {
    const token = `vt-${randomBytes(6).toString('hex')}`;
    try {
      const u = new URL(url);
      u.searchParams.set('validationToken', token);
      const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, signal: AbortSignal.timeout(10_000) });
      fake.validations++;
      return r.status === 200 && (r.headers.get('content-type') ?? '').startsWith('text/plain') && (await r.text()) === token;
    } catch {
      return false;
    }
  };
  const mailJson = (m: FakeGraphMessage, withBody: boolean) => ({
    id: m.id, conversationId: m.conversationId, subject: m.subject, receivedDateTime: m.receivedDateTime, bodyPreview: m.body.slice(0, 80),
    hasAttachments: m.attachments.length > 0, from: { emailAddress: { name: m.from.split('@')[0], address: m.from } },
    toRecipients: [{ emailAddress: { address: m.to } }], ccRecipients: [],
    ...(withBody ? { body: { contentType: 'text', content: m.body } } : {}),
  });

  const under = (id: string, folderId: string): boolean => {
    let cur = items.get(id);
    for (let i = 0; cur && i < 50; i++) {
      if (cur.parentId === folderId) return true;
      cur = cur.parentId ? items.get(cur.parentId) : undefined;
    }
    return false;
  };
  const toJson = (it: FakeGraphItem) => it.deleted
    ? { id: it.id, deleted: { state: 'deleted' }, parentReference: { id: it.parentId, driveId } }
    : {
      id: it.id, name: it.name, eTag: `"{${it.id}},${it.version}"`, cTag: `"c:{${it.id}},${it.version}"`, size: it.content.length,
      webUrl: `https://contoso.sharepoint.example/${it.id}`, parentReference: { id: it.parentId, driveId, path: `/drives/${driveId}/root:` },
      ...(it.folder ? { folder: { childCount: 0 } } : { file: { mimeType: 'text/plain', hashes: {} } }),
    };

  const srv = await startFake(async (req, res) => {
    const p = req.url.pathname;
    const login = `/${opts.tenant}/oauth2/v2.0`;
    if (p === `${login}/authorize`) {
      const q = req.url.searchParams;
      if (q.get('client_id') !== opts.clientId || q.get('code_challenge_method') !== 'S256') return sendJson(res, 400, { error: 'invalid_request' });
      const code = `M.${randomBytes(8).toString('hex')}`;
      codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')! });
      const to = new URL(q.get('redirect_uri')!);
      to.searchParams.set('code', code);
      to.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { Location: to.toString() });
      return res.end();
    }
    if (p === `${login}/token` && req.method === 'POST') {
      const f = req.form();
      if (f.get('client_id') !== opts.clientId || f.get('client_secret') !== opts.clientSecret) return sendJson(res, 401, { error: 'invalid_client' });
      if (!/Files\.Read\.All|Mail\.Read/.test(f.get('scope') ?? '')) return sendJson(res, 400, { error: 'invalid_scope' });
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        if (!c || c.redirectUri !== f.get('redirect_uri') || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return sendJson(res, 400, { error: 'invalid_grant' });
      } else if (f.get('grant_type') === 'refresh_token') {
        if (!refresh.has(f.get('refresh_token') ?? '')) return sendJson(res, 400, { error: 'invalid_grant' });
      } else return sendJson(res, 400, { error: 'unsupported_grant_type' });
      const access = `eyJ.${randomBytes(10).toString('hex')}`;
      const rt = `0.${randomBytes(10).toString('hex')}`;
      tokens.add(access);
      refresh.add(rt);
      return sendJson(res, 200, { token_type: 'Bearer', scope: f.get('scope'), expires_in: 3600, access_token: access, refresh_token: rt });
    }
    if (p.startsWith('/download/')) {
      // Pre-authenticated download URL: no bearer token expected.
      const id = downloadKeys.get(p.slice('/download/'.length));
      const it = id ? items.get(id) : undefined;
      if (!it || it.deleted) return sendJson(res, 404, { error: 'gone' });
      fake.downloads++;
      return sendBytes(res, 200, it.content, 'text/plain');
    }
    if (!p.startsWith('/v1.0/')) return sendJson(res, 404, { error: { code: 'itemNotFound' } });
    if (!tokens.has(bearer(req) ?? '')) return sendJson(res, 401, { error: { code: 'InvalidAuthenticationToken' } });
    const path = p.slice('/v1.0'.length);
    if (path === '/me') return sendJson(res, 200, { mail: opts.email, userPrincipalName: opts.email });
    // ── Phase 5: search, subscriptions, mail ──
    if (path === '/search/query' && req.method === 'POST') {
      const b = req.json<{ requests?: Array<{ entityTypes?: string[]; query?: { queryString?: string }; size?: number }> }>();
      const r0 = b.requests?.[0];
      if (!r0 || r0.entityTypes?.[0] !== 'driveItem' || !r0.query?.queryString) return sendJson(res, 400, { error: { code: 'BadRequest' } });
      const term = r0.query.queryString.toLowerCase();
      const hits = [...items.values()].filter((i) => !i.deleted && !i.folder && (i.name.toLowerCase().includes(term) || i.content.toString('utf8').toLowerCase().includes(term)))
        .slice(0, r0.size ?? 25)
        .map((i) => ({ hitId: i.id, rank: 1, summary: '', resource: { '@odata.type': '#microsoft.graph.driveItem', ...toJson(i), lastModifiedDateTime: new Date().toISOString() } }));
      return sendJson(res, 200, { value: [{ searchTerms: [term], hitsContainers: [{ hits, total: hits.length, moreResultsAvailable: false }] }] });
    }
    if (path === '/subscriptions' && req.method === 'POST') {
      const b = req.json<{ changeType?: string; notificationUrl?: string; lifecycleNotificationUrl?: string; resource?: string; expirationDateTime?: string; clientState?: string }>();
      if (!b.notificationUrl || !b.resource || !b.changeType || !b.expirationDateTime) return sendJson(res, 400, { error: { code: 'InvalidRequest' } });
      const maxMinutes = b.resource.includes('messages') ? 10_080 : 42_300;
      if (Date.parse(b.expirationDateTime) > Date.now() + maxMinutes * 60_000 + 60_000) return sendJson(res, 400, { error: { code: 'InvalidRequest', message: 'expirationDateTime too far' } });
      if (!(await validate(b.notificationUrl))) return sendJson(res, 400, { error: { code: 'ValidationError', message: 'Subscription validation request failed.' } });
      if (b.lifecycleNotificationUrl && b.lifecycleNotificationUrl !== b.notificationUrl && !(await validate(b.lifecycleNotificationUrl))) return sendJson(res, 400, { error: { code: 'ValidationError' } });
      const sub: FakeGraphSubscription = {
        id: randomUUID(), resource: b.resource, changeType: b.changeType, notificationUrl: b.notificationUrl, lifecycleNotificationUrl: b.lifecycleNotificationUrl ?? null,
        clientState: b.clientState ?? '', expirationDateTime: b.expirationDateTime, renewals: 0,
      };
      subscriptions.set(sub.id, sub);
      return sendJson(res, 201, { id: sub.id, resource: sub.resource, changeType: sub.changeType, expirationDateTime: sub.expirationDateTime, notificationUrl: sub.notificationUrl });
    }
    const subm = /^\/subscriptions\/([^/]+)$/.exec(path);
    if (subm) {
      const sub = subscriptions.get(decodeURIComponent(subm[1]!));
      if (!sub) return sendJson(res, 404, { error: { code: 'ResourceNotFound' } });
      if (req.method === 'PATCH') {
        sub.expirationDateTime = req.json<{ expirationDateTime: string }>().expirationDateTime;
        sub.renewals++;
        return sendJson(res, 200, { id: sub.id, expirationDateTime: sub.expirationDateTime });
      }
      if (req.method === 'DELETE') { subscriptions.delete(sub.id); deletedSubscriptions.push(sub.id); res.writeHead(204); return res.end(); }
    }
    if (path === '/me/messages' || path === '/me/mailFolders/inbox/messages') {
      const q = req.url.searchParams;
      let list = [...mail];
      const search = q.get('$search');
      if (search) { const t = search.replace(/"/g, '').toLowerCase(); list = list.filter((m) => `${m.subject} ${m.body}`.toLowerCase().includes(t)); }
      const filter = q.get('$filter') ?? '';
      const conv = /^conversationId eq '((?:[^']|'')*)'$/.exec(filter);
      if (conv) list = list.filter((m) => m.conversationId === conv[1]!.replace(/''/g, "'"));
      const since = /^receivedDateTime gt (.+)$/.exec(filter);
      if (since) list = list.filter((m) => m.receivedDateTime > since[1]!);
      if (q.get('$orderby') === 'receivedDateTime desc' || !conv) list.sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime));
      const top = Number(q.get('$top') ?? 10);
      const textBody = String(req.headers.prefer ?? '').includes('text');
      return sendJson(res, 200, { value: list.slice(0, top).map((m) => mailJson(m, !!conv && textBody)) });
    }
    const attList = /^\/me\/messages\/([^/]+)\/attachments$/.exec(path);
    if (attList) {
      const m = mail.find((x) => x.id === decodeURIComponent(attList[1]!));
      if (!m) return sendJson(res, 404, { error: { code: 'ErrorItemNotFound' } });
      return sendJson(res, 200, { value: m.attachments.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', id: a.id, name: a.name, contentType: a.contentType, size: a.content.length, isInline: false })) });
    }
    const att = /^\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
    if (att) {
      const a = mail.find((x) => x.id === decodeURIComponent(att[1]!))?.attachments.find((x) => x.id === decodeURIComponent(att[2]!));
      if (!a) return sendJson(res, 404, { error: { code: 'ErrorItemNotFound' } });
      return sendJson(res, 200, { '@odata.type': '#microsoft.graph.fileAttachment', id: a.id, name: a.name, contentType: a.contentType, size: a.content.length, contentBytes: a.content.toString('base64') });
    }
    if (path === '/me/drive/root') return sendJson(res, 200, { id: rootId, name: 'root', webUrl: 'https://contoso-my.sharepoint.example/', parentReference: { driveId } });
    if (path === '/me/followedSites') return sendJson(res, 200, { value: [] });
    const children = new RegExp(`^/drives/${driveId.replace(/[!]/g, '\\!')}/items/([^/]+)/children$`).exec(decodeURIComponent(path));
    if (children) {
      const list = [...items.values()].filter((i) => i.parentId === children[1] && !i.deleted);
      return sendJson(res, 200, { value: list.map(toJson) });
    }
    const content = new RegExp(`^/drives/${driveId.replace(/[!]/g, '\\!')}/items/([^/]+)/content$`).exec(decodeURIComponent(path));
    if (content) {
      const it = items.get(content[1]!);
      if (!it || it.deleted) return sendJson(res, 404, { error: { code: 'itemNotFound' } });
      const key = randomBytes(8).toString('hex');
      downloadKeys.set(key, it.id);
      res.writeHead(302, { Location: `${base}/download/${key}` });
      return res.end();
    }
    const delta = new RegExp(`^/drives/${driveId.replace(/[!]/g, '\\!')}/items/([^/]+)/delta$`).exec(decodeURIComponent(path));
    if (delta) {
      const folderId = delta[1]!;
      const token = req.url.searchParams.get('token');
      const page = Number(req.url.searchParams.get('page') ?? 0);
      let ids: string[];
      if (token) {
        const [epoch, from] = token.split('.').map(Number);
        if (epoch !== tokenEpoch) return sendJson(res, 410, { error: { code: 'resyncRequired' } });
        ids = [...new Set(log.slice(from))];
      } else {
        ids = [...items.values()].filter((i) => !i.deleted && (i.id === folderId || under(i.id, folderId))).map((i) => i.id);
      }
      const inScope = ids.map((id) => items.get(id)!).filter((i) => i && (i.id === folderId || under(i.id, folderId) || i.deleted));
      // Parents before children (Graph's documented order), two items per page to exercise nextLink.
      const depth = (i: FakeGraphItem) => { let d = 0; let c = i; while (c.parentId && d < 50) { d++; c = items.get(c.parentId)!; } return d; };
      inScope.sort((a, b) => depth(a) - depth(b));
      const pageItems = inScope.slice(page * 2, page * 2 + 2);
      const more = inScope.length > page * 2 + 2;
      const self = `${base}/v1.0/drives/${driveId}/items/${folderId}/delta`;
      return sendJson(res, 200, {
        value: pageItems.map(toJson),
        ...(more
          ? { '@odata.nextLink': `${self}?${token ? `token=${token}&` : ''}page=${page + 1}` }
          : { '@odata.deltaLink': `${self}?token=${tokenEpoch}.${log.length}` }),
      });
    }
    const single = new RegExp(`^/drives/${driveId.replace(/[!]/g, '\\!')}/items/([^/]+)$`).exec(decodeURIComponent(path));
    if (single) {
      const it = items.get(single[1]!);
      if (!it || it.deleted) return sendJson(res, 404, { error: { code: 'itemNotFound' } });
      return sendJson(res, 200, toJson(it));
    }
    return sendJson(res, 404, { error: { code: 'itemNotFound' } });
  });
  base = srv.url;

  Object.assign(fake, {
    ...srv,
    loginBase: srv.url,
    graphBase: `${srv.url}/v1.0`,
    driveId, rootId, items,
    addFolder(name: string, parentId: string) {
      const id = newId();
      items.set(id, { id, name, parentId, folder: true, content: Buffer.alloc(0), version: 1, deleted: false });
      log.push(id);
      return id;
    },
    addFile(name: string, parentId: string, text: string) {
      const id = newId();
      items.set(id, { id, name, parentId, folder: false, content: Buffer.from(text), version: 1, deleted: false });
      log.push(id);
      return id;
    },
    updateFile(id: string, text: string) {
      const it = items.get(id)!;
      it.content = Buffer.from(text);
      it.version++;
      log.push(id);
    },
    remove(id: string) {
      items.get(id)!.deleted = true;
      log.push(id);
    },
    expireDeltaTokens() { tokenEpoch++; },
    subscriptions, deletedSubscriptions, mail,
    async notify(subscriptionId: string, o: { lifecycleEvent?: string; clientState?: string } = {}) {
      const sub = subscriptions.get(subscriptionId);
      if (!sub) throw new Error(`no subscription ${subscriptionId}`);
      const url = o.lifecycleEvent ? (sub.lifecycleNotificationUrl ?? sub.notificationUrl) : sub.notificationUrl;
      const r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: [{
          subscriptionId: sub.id, clientState: o.clientState ?? sub.clientState, changeType: sub.changeType, resource: sub.resource,
          tenantId: 'contoso-tenant', subscriptionExpirationDateTime: sub.expirationDateTime, ...(o.lifecycleEvent ? { lifecycleEvent: o.lifecycleEvent } : {}),
        }] }),
      });
      return r.status;
    },
    addMail(m: { conversationId?: string; from: string; to: string; subject: string; body: string; attachments?: Array<{ name: string; contentType: string; content: string }> }) {
      const id = `AAMk${(++mailSeq).toString().padStart(4, '0')}=`;
      const row: FakeGraphMessage = {
        id, conversationId: m.conversationId ?? `AAQk/conv+${mailSeq}=`, subject: m.subject, from: m.from, to: m.to, body: m.body,
        receivedDateTime: new Date(Date.now() + mailSeq * 1000).toISOString(),
        attachments: (m.attachments ?? []).map((a, i) => ({ id: `ATT${mailSeq}-${i}`, name: a.name, contentType: a.contentType, content: Buffer.from(a.content) })),
      };
      mail.push(row);
      return row;
    },
  });
  return fake as FakeGraph;
}
