// Fake Google OAuth (authorize + token with PKCE) and Drive v3 (about, files.list, get?alt=media, export, changes).
import { createHash, randomBytes } from 'node:crypto';
import { bearer, sendBytes, sendJson, startFake, type FakeServer } from './http.js';

export interface FakeDriveFile { id: string; name: string; mimeType: string; parents: string[]; content: Buffer; version: number; trashed: boolean }

export interface FakeGoogle extends FakeServer {
  authUrl: string;
  tokenUrl: string;
  driveBase: string;
  files: Map<string, FakeDriveFile>;
  addFolder(name: string, parent: string, id?: string): string;
  addFile(name: string, parent: string, content: string, mimeType?: string): string;
  updateFile(id: string, content: string): void;
  trash(id: string): void;
  move(id: string, parent: string): void;
  /** Issued access tokens; expire one to test refresh. */
  accessTokens: Set<string>;
  refreshCount: number;
}

export async function startFakeGoogle(opts: { clientId: string; clientSecret: string; email: string }): Promise<FakeGoogle> {
  const files = new Map<string, FakeDriveFile>();
  const changes: string[] = []; // file ids, index = change number
  const codes = new Map<string, { challenge: string; redirectUri: string }>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  let n = 0;
  const newId = (p: string) => `${p}${(++n).toString(36)}${randomBytes(3).toString('hex')}`;
  const note = (id: string) => { changes.push(id); };
  const etag = (f: FakeDriveFile) => createHash('md5').update(f.content).digest('hex');

  const issue = () => {
    const access = `ya29.${randomBytes(12).toString('hex')}`;
    accessTokens.add(access);
    return access;
  };

  const meta = (f: FakeDriveFile) => ({
    id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: f.trashed, version: String(f.version),
    modifiedTime: new Date().toISOString(), webViewLink: `https://drive.example.com/${f.id}`,
    ...(f.mimeType.startsWith('application/vnd.google-apps.') ? {} : { md5Checksum: etag(f), size: String(f.content.length) }),
  });

  const fake: Partial<FakeGoogle> & { refreshCount: number } = { refreshCount: 0 };
  const srv = await startFake((req, res) => {
    const p = req.url.pathname;
    // ── OAuth ──
    if (p === '/o/oauth2/v2/auth') {
      const q = req.url.searchParams;
      if (q.get('client_id') !== opts.clientId || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return sendJson(res, 400, { error: 'invalid_request' });
      const code = `4/${randomBytes(8).toString('hex')}`;
      codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')! });
      const to = new URL(q.get('redirect_uri')!);
      to.searchParams.set('code', code);
      to.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { Location: to.toString() });
      return res.end();
    }
    if (p === '/token' && req.method === 'POST') {
      const f = req.form();
      if (f.get('client_id') !== opts.clientId || f.get('client_secret') !== opts.clientSecret) return sendJson(res, 401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const verifier = f.get('code_verifier') ?? '';
        if (!c || c.redirectUri !== f.get('redirect_uri') || createHash('sha256').update(verifier).digest('base64url') !== c.challenge) return sendJson(res, 400, { error: 'invalid_grant' });
        const refresh = `1//${randomBytes(10).toString('hex')}`;
        refreshTokens.add(refresh);
        return sendJson(res, 200, { access_token: issue(), refresh_token: refresh, expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.readonly', token_type: 'Bearer' });
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (!refreshTokens.has(f.get('refresh_token') ?? '')) return sendJson(res, 400, { error: 'invalid_grant' });
        fake.refreshCount++;
        return sendJson(res, 200, { access_token: issue(), expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.readonly', token_type: 'Bearer' });
      }
      return sendJson(res, 400, { error: 'unsupported_grant_type' });
    }
    // ── Drive ──
    if (!p.startsWith('/drive/v3/')) return sendJson(res, 404, { error: 'not found' });
    if (!accessTokens.has(bearer(req) ?? '')) return sendJson(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
    const q = req.url.searchParams;
    if (p === '/drive/v3/about') return sendJson(res, 200, { user: { emailAddress: opts.email, displayName: 'Drive User' } });
    if (p === '/drive/v3/files') {
      const m = /^'([^']+)' in parents and trashed = false( and mimeType = '([^']+)')?$/.exec(q.get('q') ?? '');
      if (!m) return sendJson(res, 400, { error: { message: 'unsupported q' } });
      const list = [...files.values()].filter((f) => f.parents.includes(m[1]!) && !f.trashed && (!m[3] || f.mimeType === m[3]));
      return sendJson(res, 200, { files: list.map(meta) });
    }
    if (p === '/drive/v3/changes/startPageToken') return sendJson(res, 200, { startPageToken: String(changes.length) });
    if (p === '/drive/v3/changes') {
      const start = Number(q.get('pageToken'));
      if (!Number.isInteger(start) || start > changes.length) return sendJson(res, 404, { error: { message: 'Invalid page token' } });
      const slice = changes.slice(start);
      const seen = new Set<string>();
      const out = [];
      for (let i = slice.length - 1; i >= 0; i--) { // latest state per file
        const id = slice[i]!;
        if (seen.has(id)) continue;
        seen.add(id);
        const f = files.get(id);
        out.unshift(f ? { fileId: id, removed: false, file: meta(f) } : { fileId: id, removed: true });
      }
      return sendJson(res, 200, { changes: out, newStartPageToken: String(changes.length) });
    }
    const fm = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(p);
    if (fm) {
      const f = files.get(decodeURIComponent(fm[1]!));
      if (!f || f.trashed) return sendJson(res, 404, { error: { message: 'File not found' } });
      if (fm[2]) {
        if (!f.mimeType.startsWith('application/vnd.google-apps.')) return sendJson(res, 403, { error: { message: 'Export only supports Docs Editors files.' } });
        return sendBytes(res, 200, f.content, q.get('mimeType') ?? 'application/octet-stream');
      }
      if (q.get('alt') === 'media') {
        if (f.mimeType.startsWith('application/vnd.google-apps.')) return sendJson(res, 403, { error: { message: 'Use export' } });
        return sendBytes(res, 200, f.content, f.mimeType);
      }
      return sendJson(res, 200, meta(f));
    }
    return sendJson(res, 404, { error: 'not found' });
  });

  Object.assign(fake, {
    ...srv,
    authUrl: `${srv.url}/o/oauth2/v2/auth`,
    tokenUrl: `${srv.url}/token`,
    driveBase: srv.url,
    files,
    accessTokens,
    addFolder(name: string, parent: string, id?: string) {
      const fid = id ?? newId('fold');
      files.set(fid, { id: fid, name, mimeType: 'application/vnd.google-apps.folder', parents: [parent], content: Buffer.alloc(0), version: 1, trashed: false });
      note(fid);
      return fid;
    },
    addFile(name: string, parent: string, content: string, mimeType = 'text/plain') {
      const fid = newId('file');
      files.set(fid, { id: fid, name, mimeType, parents: [parent], content: Buffer.from(content), version: 1, trashed: false });
      note(fid);
      return fid;
    },
    updateFile(id: string, content: string) {
      const f = files.get(id)!;
      f.content = Buffer.from(content);
      f.version++;
      note(id);
    },
    trash(id: string) {
      files.get(id)!.trashed = true;
      note(id);
    },
    move(id: string, parent: string) {
      files.get(id)!.parents = [parent];
      note(id);
    },
  });
  return fake as FakeGoogle;
}
