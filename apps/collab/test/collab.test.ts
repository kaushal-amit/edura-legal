/**
 * Collaboration server: ticket auth (valid / invalid / expired / wrong document / forbidden), read-only for view
 * access, persistence round trip (edits → documents.ydoc + contentText + version → reload in a fresh server),
 * server-made updates reaching clients, revocation on re-auth, debounced `document.updated`, GET /health.
 *
 * Uses the real Postgres (rows created directly) and a stub authorizer standing in for the API's
 * POST /api/documents/collab/authorize. Skips when Postgres is not reachable.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthorizeInput, AuthorizeResult, CollabServer } from '../src/server.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
// CommonJS everywhere, so the test, the provider and the server share one Yjs instance.
const Y = require('yjs') as typeof import('yjs');
const { HocuspocusProvider } = require('@hocuspocus/provider') as typeof import('@hocuspocus/provider');
type HocuspocusProvider = import('@hocuspocus/provider').HocuspocusProvider;
type YDoc = import('yjs').Doc;
db.loadEnv();
const { createCollabServer } = require('../dist/server.js') as typeof import('../src/server.js');
const { signTicket } = require('../dist/ticket.js') as typeof import('../src/ticket.js');

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from documents limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[collab test] Postgres not reachable: skipping');

const SECRET = 'collab-test-secret';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Changes one character in the middle of the ticket's signature. */
function tamper(t: string): string {
  const [body, sig] = t.split('.') as [string, string];
  const i = Math.floor(sig.length / 2);
  return `${body}.${sig.slice(0, i)}${sig[i] === 'A' ? 'B' : 'A'}${sig.slice(i + 1)}`;
}
/** The same signature bytes with a non-canonical last character (the spare bit set). */
function respell(t: string): string {
  const [body, sig] = t.split('.') as [string, string];
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = alphabet.indexOf(sig.at(-1)!);
  return `${body}.${sig.slice(0, -1)}${alphabet[last ^ 1]}`;
}
async function until(cond: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await sleep(50); }
  throw new Error('condition not met in time');
}

/** Appends a paragraph the way y-prosemirror encodes it. */
function addParagraph(doc: YDoc, text: string) {
  doc.transact(() => {
    const p = new Y.XmlElement('paragraph');
    doc.getXmlFragment('default').push([p]);
    const t = new Y.XmlText();
    p.push([t]);
    t.insert(0, text);
  });
}

describe.skipIf(!ok)('collaboration server', () => {
  let workspaceId: string; let ownerId: string; let otherId: string; let documentId: string;
  let collab: CollabServer; let url: string;
  const sessionId = 'a'.repeat(64);
  const grants = new Map<string, AuthorizeResult['permission'] | null>();
  const authorizeCalls: AuthorizeInput[] = [];
  const events: { documentId: string; data: Record<string, unknown> }[] = [];
  const providers: HocuspocusProvider[] = [];

  async function start() {
    collab = createCollabServer({
      port: 0, secret: SECRET, redis: false, debounce: 50, maxDebounce: 200, reauthMs: 0, eventWindowMs: 1500,
      authorize: async (a) => {
        authorizeCalls.push(a);
        const p = grants.get(a.userId);
        return p ? { permission: p, user: { id: a.userId, name: `User ${a.userId.slice(0, 4)}` } } : null;
      },
      emitEvent: async (_ws, id, data) => { events.push({ documentId: id, data }); },
    });
    await collab.listen();
    url = `ws://127.0.0.1:${collab.server.address.port}`;
  }

  function connect(token: string, name = documentId) {
    const doc = new Y.Doc({ gc: false });
    const state = { failed: null as string | null, synced: false, scope: null as string | null, closed: false };
    const provider = new HocuspocusProvider({
      url, name, token, document: doc,
      onAuthenticationFailed: ({ reason }) => { state.failed = reason || 'failed'; },
      onAuthenticated: () => { state.scope = provider.authorizedScope ?? null; },
      onSynced: () => { state.synced = true; },
      onClose: () => { state.closed = true; },
    });
    providers.push(provider);
    return { doc, provider, state };
  }
  const ticket = (userId: string, docId = documentId, ttl = 60) =>
    signTicket(SECRET, { d: docId, u: userId, w: workspaceId, s: sessionId, p: 'edit' }, ttl);

  const row = async () => (await db.getDb().select().from(db.documents).where(db.eq(db.documents.id, documentId)))[0]!;

  beforeAll(async () => {
    const d = db.getDb();
    const run = randomUUID().slice(0, 8);
    const [ws] = await d.insert(db.workspaces).values({ name: `Collab ${run}`, settings: {} as never, wrappedDataKey: Buffer.alloc(48) }).returning();
    workspaceId = ws!.id;
    const [u1, u2] = await d.insert(db.users).values([
      { email: `owner-${run}@collab-test.edura.test`, name: 'Owner' },
      { email: `other-${run}@collab-test.edura.test`, name: 'Other' },
    ]).returning();
    ownerId = u1!.id; otherId = u2!.id;
    const [doc] = await d.insert(db.documents).values({ workspaceId, ownerId, title: 'Collab test', version: 1 }).returning();
    documentId = doc!.id;
    await start();
  });

  afterAll(async () => {
    for (const p of providers) p.destroy();
    await collab?.destroy();
    if (workspaceId) {
      await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
      await db.getDb().delete(db.users).where(db.inArray(db.users.id, [ownerId, otherId]));
    }
  });

  it('serves GET /health', async () => {
    const res = await fetch(`http://127.0.0.1:${collab.server.address.port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });

  it('rejects invalid, expired, wrong-document and forbidden tickets', async () => {
    grants.set(ownerId, 'owner');
    const bad = connect('not-a-ticket');
    // Tamper a character in the middle of the signature (always changes the signed bytes).
    const forged = connect(tamper(ticket(ownerId)));
    const expired = connect(ticket(ownerId, documentId, -5));
    const otherDoc = connect(ticket(ownerId, randomUUID()));
    const respelled = connect(respell(ticket(ownerId)));
    grants.set(otherId, null);
    const forbidden = connect(ticket(otherId));
    const all = [bad, forged, expired, otherDoc, respelled, forbidden];
    await until(() => all.every((c) => c.state.failed !== null));
    for (const c of all) expect(c.state.synced).toBe(false);
    // Only the well-signed ticket for this document reached the access check.
    expect(authorizeCalls.some((a) => a.userId === otherId)).toBe(true);
  });

  it('persists edits from a valid connection (ydoc, text projection, version)', async () => {
    grants.set(ownerId, 'owner');
    const before = (await row()).version;
    const c = connect(ticket(ownerId));
    await until(() => c.state.synced);
    expect(c.state.scope).toBe('read-write');
    addParagraph(c.doc, 'The Supplier must deliver the Services.');
    await until(async () => (await row()).contentText.includes('The Supplier must deliver'));
    const r = await row();
    expect(r.version).toBeGreaterThan(before);
    const stored = new Y.Doc({ gc: false });
    Y.applyUpdate(stored, new Uint8Array(r.ydoc!));
    expect(stored.getXmlFragment('default').toString()).toContain('The Supplier must deliver the Services.');
    // A domain event was emitted for the edit.
    await until(() => events.some((e) => e.documentId === documentId));
  });

  it('makes view connections read-only (their edits are not applied)', async () => {
    grants.set(otherId, 'view');
    const viewer = connect(ticket(otherId));
    await until(() => viewer.state.synced);
    expect(viewer.state.scope).toBe('readonly');
    const v = (await row()).version;
    addParagraph(viewer.doc, 'Viewer edit that must not persist');
    await sleep(600);
    const r = await row();
    expect(r.contentText).not.toContain('Viewer edit');
    expect(r.version).toBe(v);
  });

  it('debounces document.updated to one event per window plus a trailing one', async () => {
    const c = connect(ticket(ownerId));
    await until(() => c.state.synced);
    const n = events.length;
    addParagraph(c.doc, 'Second edit');
    await sleep(300);
    addParagraph(c.doc, 'Third edit');
    await until(async () => (await row()).contentText.includes('Third edit'));
    // Inside the window: no new event yet; the trailing one arrives when the window closes.
    expect(events.length - n).toBeLessThanOrEqual(1);
    await until(() => events.length > n, 4000);
    await sleep(200);
    expect(events.length - n).toBe(1);
  });

  it('delivers server-made updates (restore) to live clients and keeps them on store', async () => {
    const c = connect(ticket(ownerId));
    await until(() => c.state.synced);
    // The API's restore path: change the stored state and publish the incremental update.
    const server = new Y.Doc({ gc: false });
    Y.applyUpdate(server, new Uint8Array((await row()).ydoc!));
    const sv = Y.encodeStateVector(server);
    addParagraph(server, 'Restored paragraph');
    const update = Y.encodeStateAsUpdate(server, sv);
    expect(collab.applyServerUpdate(documentId, update)).toBe(true);
    await until(() => c.doc.getXmlFragment('default').toString().includes('Restored paragraph'));
    await until(async () => (await row()).contentText.includes('Restored paragraph'));
  });

  it('flushes on request and tells clients when their access changes', async () => {
    grants.set(otherId, 'edit');
    const messages: string[] = [];
    const c = connect(ticket(otherId));
    c.provider.on('stateless', ({ payload }: { payload: string }) => messages.push(payload));
    await until(() => c.state.synced);
    addParagraph(c.doc, 'Flushed paragraph');
    await sleep(20);
    c.provider.sendStateless(JSON.stringify({ type: 'flush', id: 'f1' }));
    await until(() => messages.some((m) => m.includes('"flushed"') && m.includes('f1')));
    expect((await row()).contentText).toContain('Flushed paragraph');
    grants.set(otherId, 'view');
    await collab.reauthorize(documentId);
    await until(() => messages.some((m) => m.includes('"access"') && m.includes('"readOnly":true')));
  });

  it('closes connections whose access was revoked on re-authorization', async () => {
    grants.set(otherId, 'edit');
    const c = connect(ticket(otherId));
    await until(() => c.state.synced);
    grants.set(otherId, null);
    await collab.reauthorize(documentId);
    await until(() => c.state.closed || c.provider.isAuthenticated === false);
  });

  it('round-trips through a server restart (persistence)', async () => {
    for (const p of providers.splice(0)) p.destroy();
    await sleep(300);
    await collab.destroy();
    await start();
    const c = connect(ticket(ownerId));
    await until(() => c.state.synced);
    const text = c.doc.getXmlFragment('default').toString();
    expect(text).toContain('The Supplier must deliver the Services.');
    expect(text).toContain('Restored paragraph');
    expect(text).not.toContain('Viewer edit');
    expect(text).toContain('Flushed paragraph');
  });
});
