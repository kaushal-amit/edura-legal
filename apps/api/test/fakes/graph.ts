// Fake Microsoft identity platform (authorize + token with PKCE) and Graph (me, drive root, followed sites,
// children, folder-scoped delta with nextLink/deltaLink and 410 resync, /content → 302 pre-authenticated URL).
import { createHash, randomBytes } from 'node:crypto';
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
  const fake: Partial<FakeGraph> & { downloads: number } = { downloads: 0 };
  let base = '';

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

  const srv = await startFake((req, res) => {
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
      if (!(f.get('scope') ?? '').includes('Files.Read.All')) return sendJson(res, 400, { error: 'invalid_scope' });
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
  });
  return fake as FakeGraph;
}
