// Fake Google OAuth (authorize + token with PKCE) and Drive v3 (about, files.list, get?alt=media, export, changes).
// Phase 5 (agent L): Drive full-text search, changes.watch channels (with `pushChange()` to deliver a notification the
// way Google does: headers only), channels.stop; and Gmail (profile, threads, messages, attachments, watch, history).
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
  // Phase 5
  channels: Map<string, FakeDriveChannel>;
  stopped: string[];
  /** POSTs a channel notification (X-Goog-* headers, empty body) to every open channel; returns the HTTP statuses. */
  pushChange(opts?: { state?: string; token?: string }): Promise<number[]>;
  gmail: FakeGmail;
}

export interface FakeDriveChannel { id: string; resourceId: string; address: string; token: string; expiration: number; pageToken: string }

export interface FakeGmailMessage {
  id: string; threadId: string; from: string; to: string; subject: string; date: string; body: string;
  attachments: Array<{ id: string; filename: string; mimeType: string; data: Buffer }>;
}

export interface FakeGmail {
  messages: FakeGmailMessage[];
  historyId: number;
  watches: Array<{ topicName: string }>;
  stops: number;
  addMessage(m: { threadId?: string; from: string; to: string; subject: string; body: string; attachments?: Array<{ filename: string; mimeType: string; content: string }> }): FakeGmailMessage;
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
  const channels = new Map<string, FakeDriveChannel>();
  const stopped: string[] = [];
  const gmail: FakeGmail = {
    messages: [], historyId: 1000, watches: [], stops: 0,
    addMessage(m) {
      const id = `msg${(++n).toString(16)}`;
      const row: FakeGmailMessage = {
        id, threadId: m.threadId ?? `thr${n.toString(16)}`, from: m.from, to: m.to, subject: m.subject, body: m.body,
        date: new Date(Date.now() + n * 1000).toUTCString(),
        attachments: (m.attachments ?? []).map((a, i) => ({ id: `att${n}x${i}`, filename: a.filename, mimeType: a.mimeType, data: Buffer.from(a.content) })),
      };
      gmail.messages.push(row);
      gmail.historyId++;
      gmailHistory.push({ historyId: gmail.historyId, messageId: id, threadId: row.threadId });
      return row;
    },
  };
  const gmailHistory: Array<{ historyId: number; messageId: string; threadId: string }> = [];
  const gmailPayload = (m: FakeGmailMessage, format: string) => {
    const headers = [
      { name: 'From', value: m.from }, { name: 'To', value: m.to }, { name: 'Subject', value: m.subject }, { name: 'Date', value: m.date },
      { name: 'Content-Type', value: m.attachments.length ? 'multipart/mixed; boundary="b"' : 'text/plain; charset=UTF-8' },
    ];
    if (format === 'metadata') return { headers };
    if (!m.attachments.length) return { mimeType: 'text/plain', headers, body: { size: m.body.length, data: Buffer.from(m.body).toString('base64url') } };
    return {
      mimeType: 'multipart/mixed', headers, parts: [
        { partId: '0', mimeType: 'text/plain', filename: '', body: { size: m.body.length, data: Buffer.from(m.body).toString('base64url') } },
        ...m.attachments.map((a, i) => ({ partId: String(i + 1), mimeType: a.mimeType, filename: a.filename, body: { attachmentId: a.id, size: a.data.length } })),
      ],
    };
  };
  const gmailMessageJson = (m: FakeGmailMessage, format: string) => ({
    id: m.id, threadId: m.threadId, snippet: m.body.slice(0, 80), labelIds: ['INBOX'], internalDate: String(Date.parse(m.date)), payload: gmailPayload(m, format),
  });
  const srv = await startFake(async (req, res) => {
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
    // ── Gmail ──
    if (p.startsWith('/gmail/v1/users/me/')) {
      if (!accessTokens.has(bearer(req) ?? '')) return sendJson(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
      const g = p.slice('/gmail/v1/users/me'.length);
      const q = req.url.searchParams;
      if (g === '/profile') return sendJson(res, 200, { emailAddress: opts.email, historyId: String(gmail.historyId) });
      if (g === '/threads') {
        const term = (q.get('q') ?? '').toLowerCase();
        const ids = [...new Set([...gmail.messages].reverse().filter((m) => !term || `${m.subject} ${m.body}`.toLowerCase().includes(term)).map((m) => m.threadId))];
        const max = Number(q.get('maxResults') ?? 20);
        const start = Number(q.get('pageToken') ?? 0);
        const page = ids.slice(start, start + max);
        return sendJson(res, 200, { threads: page.map((id) => ({ id, snippet: gmail.messages.filter((m) => m.threadId === id).at(-1)!.body.slice(0, 80) })), ...(start + max < ids.length ? { nextPageToken: String(start + max) } : {}) });
      }
      const tm = /^\/threads\/([^/]+)$/.exec(g);
      if (tm) {
        const msgs = gmail.messages.filter((m) => m.threadId === decodeURIComponent(tm[1]!));
        if (!msgs.length) return sendJson(res, 404, { error: { code: 404, message: 'Requested entity was not found.' } });
        return sendJson(res, 200, { id: msgs[0]!.threadId, messages: msgs.map((m) => gmailMessageJson(m, q.get('format') ?? 'full')) });
      }
      const am = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(g);
      if (am) {
        const a = gmail.messages.find((m) => m.id === am[1])?.attachments.find((x) => x.id === am[2]);
        if (!a) return sendJson(res, 404, { error: { code: 404 } });
        return sendJson(res, 200, { size: a.data.length, data: a.data.toString('base64url') });
      }
      if (g === '/watch' && req.method === 'POST') {
        const b = req.json<{ topicName?: string }>();
        if (!b.topicName) return sendJson(res, 400, { error: { message: 'topicName required' } });
        gmail.watches.push({ topicName: b.topicName });
        return sendJson(res, 200, { historyId: String(gmail.historyId), expiration: String(Date.now() + 7 * 24 * 3600_000) });
      }
      if (g === '/stop' && req.method === 'POST') { gmail.stops++; res.writeHead(204); return res.end(); }
      if (g === '/history') {
        const startId = Number(q.get('startHistoryId'));
        if (!Number.isFinite(startId) || startId < 1000) return sendJson(res, 404, { error: { code: 404 } });
        const added = gmailHistory.filter((h) => h.historyId > startId);
        return sendJson(res, 200, { history: added.map((h) => ({ id: String(h.historyId), messagesAdded: [{ message: { id: h.messageId, threadId: h.threadId, labelIds: ['INBOX'] } }] })), historyId: String(gmail.historyId) });
      }
      return sendJson(res, 404, { error: 'not found' });
    }
    // ── Drive ──
    if (!p.startsWith('/drive/v3/')) return sendJson(res, 404, { error: 'not found' });
    if (!accessTokens.has(bearer(req) ?? '')) return sendJson(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
    const q = req.url.searchParams;
    if (p === '/drive/v3/about') return sendJson(res, 200, { user: { emailAddress: opts.email, displayName: 'Drive User' } });
    if (p === '/drive/v3/changes/watch' && req.method === 'POST') {
      const b = req.json<{ id?: string; type?: string; address?: string; token?: string; expiration?: string }>();
      if (!b.id || b.type !== 'web_hook' || !b.address || !q.get('pageToken')) return sendJson(res, 400, { error: { message: 'invalid channel' } });
      const exp = Math.min(Number(b.expiration ?? 0) || Date.now() + 3600_000, Date.now() + 7 * 24 * 3600_000);
      const ch: FakeDriveChannel = { id: b.id, resourceId: `res-${randomBytes(4).toString('hex')}`, address: b.address, token: b.token ?? '', expiration: exp, pageToken: q.get('pageToken')! };
      channels.set(ch.id, ch);
      return sendJson(res, 200, { kind: 'api#channel', id: ch.id, resourceId: ch.resourceId, resourceUri: `${'https://www.googleapis.com'}/drive/v3/changes`, expiration: String(exp) });
    }
    if (p === '/drive/v3/channels/stop' && req.method === 'POST') {
      const b = req.json<{ id?: string; resourceId?: string }>();
      const ch = channels.get(b.id ?? '');
      if (!ch || ch.resourceId !== b.resourceId) return sendJson(res, 404, { error: { message: 'Channel not found' } });
      channels.delete(ch.id);
      stopped.push(ch.id);
      res.writeHead(204);
      return res.end();
    }
    if (p === '/drive/v3/files' && /^fullText contains '/.test(q.get('q') ?? '')) {
      const m = /^fullText contains '((?:[^'\\]|\\.)*)' and trashed = false and mimeType != '([^']+)'$/.exec(q.get('q') ?? '');
      if (!m) return sendJson(res, 400, { error: { message: 'unsupported q' } });
      const term = m[1]!.replace(/\\(.)/g, '$1').toLowerCase();
      const list = [...files.values()].filter((f) => !f.trashed && f.mimeType !== m[2] && (f.name.toLowerCase().includes(term) || f.content.toString('utf8').toLowerCase().includes(term)));
      return sendJson(res, 200, { files: list.slice(0, Number(q.get('pageSize') ?? 100)).map(meta) });
    }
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
    channels, stopped, gmail,
    async pushChange(o: { state?: string; token?: string } = {}) {
      const out: number[] = [];
      let msg = 1;
      for (const ch of channels.values()) {
        const r = await fetch(ch.address, {
          method: 'POST',
          headers: {
            'X-Goog-Channel-ID': ch.id, 'X-Goog-Channel-Token': o.token ?? ch.token, 'X-Goog-Resource-ID': ch.resourceId,
            'X-Goog-Resource-State': o.state ?? 'change', 'X-Goog-Message-Number': String(msg++), 'X-Goog-Resource-URI': 'https://www.googleapis.com/drive/v3/changes',
          },
        });
        out.push(r.status);
      }
      return out;
    },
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
