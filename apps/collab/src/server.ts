/**
 * Phase 6 — Edura collaboration server (Hocuspocus, MIT).
 *
 * - Auth: every WebSocket connection presents a short-lived HMAC ticket minted by the API
 *   (POST /api/documents/:id/ticket). The ticket is verified locally, then access is re-checked with the API
 *   (POST /api/documents/collab/authorize: session still valid, user still a member, current document permission).
 *   View permission → read-only connection. Connections are re-authorized periodically and on access changes.
 * - Persistence: documents.ydoc (gc:false Yjs state) + contentText projection + version bump, merged under a row
 *   lock with whatever the API wrote meanwhile (restores), so no writer loses changes.
 * - Events: `document.updated` (emitDomainEvent) at most once a minute per document (trailing), snapshots /
 *   restores emit from the API.
 * - Redis channel `edura:collab:documents`: server-made updates (restore), re-auth, delete, stateless broadcasts.
 * - GET /health.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server, type Document as HocusDocument, type Connection } from '@hocuspocus/server';
import * as Y from 'yjs';
import { documents, eq, getDb, sql } from '@edura/db';
import { emitDomainEvent, newRedis } from '@edura/queue';
import type pino from 'pino';
import { projectText } from './model.js';
import { serviceKey, verifyTicket, type CollabPermission } from './ticket.js';

export const COLLAB_CHANNEL = 'edura:collab:documents';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SERVER_ORIGIN = 'edura-server';
const STATELESS_TYPES = new Set(['comments', 'snapshots', 'suggestions']);

export interface AuthorizeInput { documentId: string; userId: string; workspaceId: string; sessionId: string }
export interface AuthorizeResult { permission: CollabPermission; user: { id: string; name: string } }
/** Returns the caller's current permission, null when access is denied; throws when the check itself failed. */
export type Authorizer = (a: AuthorizeInput) => Promise<AuthorizeResult | null>;

export interface ConnectionContext extends AuthorizeInput {
  permission: CollabPermission;
  name: string;
}

export interface CollabOptions {
  port: number;
  /** SESSION_SECRET (ticket and service keys are derived from it). */
  secret: string;
  /** Defaults to the HTTP authorizer against `apiUrl`. */
  authorize?: Authorizer;
  apiUrl?: string;
  /** Store debounce (ms). */
  debounce?: number;
  maxDebounce?: number;
  /** Periodic re-authorization of open connections (ms, 0 = off). */
  reauthMs?: number;
  /** `document.updated` window (ms). */
  eventWindowMs?: number;
  /** Subscribe to the Redis channel (default true). */
  redis?: boolean;
  /** Emits domain events (default: emitDomainEvent). */
  emitEvent?: (workspaceId: string, documentId: string, data: Record<string, unknown>) => Promise<unknown>;
  logger?: Pick<pino.Logger, 'info' | 'warn' | 'error' | 'debug'>;
}

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };

/** Calls the API's collab/authorize route with the service key. */
export function httpAuthorizer(apiUrl: string, secret: string): Authorizer {
  const key = serviceKey(secret);
  const url = `${apiUrl.replace(/\/+$/, '')}/api/documents/collab/authorize`;
  return async (a) => {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-edura-collab-key': key }, body: JSON.stringify(a),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw new Error(`authorize failed with HTTP ${res.status}`);
    const body = await res.json() as { permission: CollabPermission; user: { id: string; name: string } };
    return { permission: body.permission, user: body.user };
  };
}

const readOnly = (p: CollabPermission) => p === 'view';

export interface CollabServer {
  server: Server;
  listen(): Promise<void>;
  destroy(): Promise<void>;
  /** Re-authorizes every connection of a document (or all documents). */
  reauthorize(documentId?: string): Promise<void>;
  /** Applies a server-made update to a loaded document (no-op when not loaded). */
  applyServerUpdate(documentId: string, update: Uint8Array): boolean;
}

export function createCollabServer(opts: CollabOptions): CollabServer {
  const log = opts.logger ?? silent;
  const authorize = opts.authorize ?? httpAuthorizer(opts.apiUrl ?? 'http://localhost:4000', opts.secret);
  const windowMs = opts.eventWindowMs ?? 60_000;
  const emit = opts.emitEvent ?? ((ws, id, data) => emitDomainEvent(ws, 'document.updated', { type: 'document', id }, data));
  const lastEvent = new Map<string, number>();
  const trailing = new Map<string, NodeJS.Timeout>();
  let unsub: (() => Promise<void>) | null = null;
  let reauthTimer: NodeJS.Timeout | null = null;

  async function fireEvent(documentId: string, workspaceId: string, data: Record<string, unknown>) {
    lastEvent.set(documentId, Date.now());
    await Promise.resolve(emit(workspaceId, documentId, data)).catch((e) => log.warn({ documentId, err: (e as Error).message }, 'document.updated not emitted'));
  }

  /** At most one event per window; a change inside the window schedules one trailing event at its end. */
  function scheduleEvent(documentId: string, workspaceId: string, data: Record<string, unknown>) {
    const since = Date.now() - (lastEvent.get(documentId) ?? 0);
    if (since >= windowMs) { void fireEvent(documentId, workspaceId, data); return; }
    if (trailing.has(documentId)) return;
    trailing.set(documentId, setTimeout(() => {
      trailing.delete(documentId);
      void fireEvent(documentId, workspaceId, data);
    }, windowMs - since).unref());
  }

  function connectionsOf(documentId: string): Connection[] {
    const doc = server.hocuspocus.documents.get(documentId);
    return doc ? doc.getConnections() : [];
  }

  async function reauthorize(documentId?: string): Promise<void> {
    const docs = documentId ? [documentId] : [...server.hocuspocus.documents.keys()];
    for (const id of docs) {
      for (const conn of connectionsOf(id)) {
        const ctx = conn.context as ConnectionContext | undefined;
        if (!ctx?.userId) continue;
        try {
          const r = await authorize({ documentId: ctx.documentId, userId: ctx.userId, workspaceId: ctx.workspaceId, sessionId: ctx.sessionId });
          if (!r) {
            log.info({ documentId: id, userId: ctx.userId }, 'access revoked; closing connection');
            conn.close({ code: 4403, reason: 'Forbidden' });
            continue;
          }
          if (ctx.permission !== r.permission) {
            ctx.permission = r.permission;
            conn.readOnly = readOnly(r.permission);
            // Tell the client so it can switch the editor to read-only (or back).
            conn.sendStateless(JSON.stringify({ type: 'access', permission: r.permission, readOnly: conn.readOnly }));
          }
        } catch (e) {
          // Keep existing connections when the API is briefly unreachable; new connections still fail closed.
          log.warn({ documentId: id, err: (e as Error).message }, 're-authorization skipped');
        }
      }
    }
  }

  async function store(documentName: string, document: HocusDocument): Promise<void> {
    if (!UUID_RE.test(documentName)) return;
    const db = getDb();
    const outcome = await db.transaction(async (tx) => {
      const [row] = await tx.select({ id: documents.id, workspaceId: documents.workspaceId, title: documents.title, ydoc: documents.ydoc })
        .from(documents).where(eq(documents.id, documentName)).for('update');
      if (!row) return null;
      // Pull in anything written directly (API restores) before saving, so the merge never drops it.
      if (row.ydoc?.byteLength) Y.applyUpdate(document, new Uint8Array(row.ydoc), SERVER_ORIGIN);
      const state = Y.encodeStateAsUpdate(document);
      const dbVector = row.ydoc?.byteLength ? Buffer.from(Y.encodeStateVectorFromUpdate(new Uint8Array(row.ydoc))) : null;
      const vector = Buffer.from(Y.encodeStateVector(document));
      if (dbVector && dbVector.equals(vector)) return { changed: false as const, row };
      const [saved] = await tx.update(documents).set({
        ydoc: Buffer.from(state), contentText: projectText(document), version: sql`${documents.version} + 1`, updatedAt: new Date(),
      }).where(eq(documents.id, documentName)).returning({ version: documents.version });
      return { changed: true as const, row, version: saved!.version };
    });
    if (!outcome) {
      log.warn({ documentId: documentName }, 'document no longer exists; closing connections');
      for (const c of connectionsOf(documentName)) c.close({ code: 4404, reason: 'Document deleted' });
      return;
    }
    if (outcome.changed) {
      log.debug({ documentId: documentName, version: outcome.version }, 'stored');
      scheduleEvent(documentName, outcome.row.workspaceId, { title: outcome.row.title, version: outcome.version, reason: 'edit' });
    }
  }

  function applyServerUpdate(documentId: string, update: Uint8Array): boolean {
    const doc = server.hocuspocus.documents.get(documentId);
    if (!doc) return false;
    Y.applyUpdate(doc, update, SERVER_ORIGIN);
    return true;
  }

  const server = new Server({
    port: opts.port,
    name: 'edura-collab',
    quiet: true,
    stopOnSignals: false,
    debounce: opts.debounce ?? 1000,
    maxDebounce: opts.maxDebounce ?? 5000,
    timeout: 30_000,
    unloadImmediately: false,
    yDocOptions: { gc: false, gcFilter: () => false },

    async onRequest({ request, response }: { request: IncomingMessage; response: ServerResponse }) {
      const path = (request.url ?? '/').split('?')[0];
      if (path === '/health' || path === '/healthz') {
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ status: 'ok', documents: server.hocuspocus.getDocumentsCount(), connections: server.hocuspocus.getConnectionsCount() }));
        throw null; // stop the default handler
      }
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('Not found');
      throw null;
    },

    async onAuthenticate({ token, documentName, connectionConfig }) {
      const ticket = verifyTicket(opts.secret, token);
      if (!ticket || ticket.d !== documentName || !UUID_RE.test(documentName)) {
        log.info({ documentId: UUID_RE.test(documentName) ? documentName : 'invalid' }, 'rejected: invalid or expired ticket');
        throw new Error('Unauthorized');
      }
      const input: AuthorizeInput = { documentId: ticket.d, userId: ticket.u, workspaceId: ticket.w, sessionId: ticket.s };
      let r: AuthorizeResult | null;
      try {
        r = await authorize(input);
      } catch (e) {
        log.error({ documentId: documentName, err: (e as Error).message }, 'rejected: access check failed');
        throw new Error('Unavailable');
      }
      if (!r) {
        log.info({ documentId: documentName, userId: ticket.u }, 'rejected: no access');
        throw new Error('Forbidden');
      }
      connectionConfig.readOnly = readOnly(r.permission);
      const ctx: ConnectionContext = { ...input, permission: r.permission, name: r.user.name };
      return ctx;
    },

    async onLoadDocument({ document, documentName }) {
      const [row] = await getDb().select({ ydoc: documents.ydoc }).from(documents).where(eq(documents.id, documentName)).limit(1);
      if (!row) throw new Error('Document not found');
      if (row.ydoc?.byteLength) Y.applyUpdate(document, new Uint8Array(row.ydoc), SERVER_ORIGIN);
      return document;
    },

    async onStoreDocument({ document, documentName }) {
      try {
        await store(documentName, document);
      } catch (e) {
        log.error({ documentId: documentName, err: (e as Error).message }, 'store failed');
        throw e;
      }
    },

    async onStateless({ payload, document, connection, documentName }) {
      // Clients announce comment / snapshot / suggestion changes; others refetch. `flush` stores now (before a
      // snapshot) and answers `flushed` to the caller.
      try {
        const msg = JSON.parse(payload) as { type?: string; id?: string };
        if (msg?.type === 'flush') {
          const id = typeof msg.id === 'string' ? msg.id.slice(0, 64) : '';
          let ok = true;
          try { await store(documentName, document); } catch { ok = false; }
          connection.sendStateless(JSON.stringify({ type: 'flushed', id, ok }));
          return;
        }
        if (!msg?.type || !STATELESS_TYPES.has(msg.type)) return;
        document.broadcastStateless(JSON.stringify({ type: msg.type }), (c) => c !== connection);
      } catch { /* ignore malformed */ }
    },
  });

  async function subscribeRedis() {
    const sub = newRedis();
    sub.on('error', (e) => log.warn({ err: e.message }, 'redis error'));
    await sub.subscribe(COLLAB_CHANNEL);
    sub.on('message', (_ch, raw) => {
      let e: { type?: string; documentId?: string; update?: string; payload?: Record<string, unknown> };
      try { e = JSON.parse(raw); } catch { return; }
      if (!e?.documentId || !UUID_RE.test(e.documentId)) return;
      const id = e.documentId;
      if (e.type === 'update' && typeof e.update === 'string') {
        applyServerUpdate(id, new Uint8Array(Buffer.from(e.update, 'base64')));
      } else if (e.type === 'reauth') {
        void reauthorize(id);
      } else if (e.type === 'deleted') {
        for (const c of connectionsOf(id)) c.close({ code: 4404, reason: 'Document deleted' });
      } else if (e.type === 'stateless' && e.payload) {
        server.hocuspocus.documents.get(id)?.broadcastStateless(JSON.stringify(e.payload));
      }
    });
    unsub = async () => { await sub.unsubscribe(COLLAB_CHANNEL).catch(() => undefined); sub.disconnect(); };
  }

  return {
    server,
    reauthorize,
    applyServerUpdate,
    async listen() {
      if (opts.redis !== false) {
        try { await subscribeRedis(); } catch (e) { log.warn({ err: (e as Error).message }, 'redis subscription failed; restores apply on next store'); }
      }
      await server.listen();
      const every = opts.reauthMs ?? 5 * 60_000;
      if (every > 0) reauthTimer = setInterval(() => { void reauthorize(); }, every).unref();
      log.info({ port: opts.port }, 'collaboration server listening');
    },
    async destroy() {
      if (reauthTimer) clearInterval(reauthTimer);
      for (const t of trailing.values()) clearTimeout(t);
      trailing.clear();
      if (unsub) await unsub();
      await server.destroy();
    },
  };
}
