import { Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { subscribe } from '@edura/queue';
import type { StreamEvent } from '@edura/shared';
import { hashToken, loadSessionAuth, sessionTokenFrom } from './guards.js';
import { onScreeningInvalidated } from './screening.js';
import { clientIp, type AuthContext, type AuthedRequest } from './types.js';

export interface SseStream {
  /** Aborted when the client disconnects (or the stream is closed). */
  readonly signal: AbortSignal;
  readonly closed: boolean;
  send(event: StreamEvent | Record<string, unknown>): void;
  /** Registers cleanup run exactly once when the stream ends for any reason. */
  onClose(fn: () => void | Promise<void>): void;
  /** Ends the response. */
  close(): void;
}

const HEARTBEAT_MS = 15_000;
/** Phase 11 — S1 (F14): how often a relayed stream re-checks the viewer's access (SSE_RECHECK_MS, default 30 s). */
const recheckMs = (): number => Math.max(200, Number(process.env.SSE_RECHECK_MS) || 30_000);

@Injectable()
export class SseService {
  private readonly logger = new Logger('SSE');

  open(req: Request, res: Response): SseStream {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    req.socket?.setKeepAlive?.(true);
    req.socket?.setNoDelay?.(true);

    const controller = new AbortController();
    const cleanups: Array<() => void | Promise<void>> = [];
    let closed = false;

    const finish = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      controller.abort();
      for (const fn of cleanups.splice(0)) {
        Promise.resolve()
          .then(fn)
          .catch((err: Error) => this.logger.warn(`sse cleanup failed: ${err.message}`));
      }
    };

    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    // 'close' on the response fires both on client disconnect and after a normal end().
    res.on('close', finish);
    res.on('error', finish);

    return {
      signal: controller.signal,
      get closed() { return closed; },
      send: (event) => {
        if (closed || res.writableEnded) return;
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      },
      onClose: (fn) => {
        if (closed) void Promise.resolve().then(fn).catch(() => undefined);
        else cleanups.push(fn);
      },
      close: () => {
        if (!res.writableEnded) res.end();
        finish();
      },
    };
  }

  /** Phase 11 — S1 (F14): the session is still valid (fresh role, active user) and the resource check passes. */
  private async stillAllowed(req: Request, recheck: (auth: AuthContext) => Promise<boolean>): Promise<boolean> {
    const current = (req as AuthedRequest).auth;
    if (!current) return false;
    const token = sessionTokenFrom(req);
    let auth = current;
    if (token && hashToken(token) === current.sessionId) {
      const fresh = await loadSessionAuth(current.sessionId, clientIp(req));
      if (!fresh.ok || fresh.auth.workspace.id !== current.workspace.id) return false;
      auth = fresh.auth;
    }
    return recheck(auth);
  }

  /** Opens an SSE stream that relays every event published on a Redis channel until the client leaves. */
  async relay(
    req: Request,
    res: Response,
    channelName: string,
    opts: {
      initial?: Array<StreamEvent | Record<string, unknown>>;
      closeWhen?: (e: StreamEvent) => boolean;
      /**
       * Phase 11 — S1 (F14): resolves false (or throws) once the viewer may no longer see the resource (share revoked,
       * wall added, session ended). Run every SSE_RECHECK_MS and right after any ethical-wall change; the stream
       * then sends `{ type: 'error', code: 'access_revoked' }` and closes.
       */
      recheck?: (auth: AuthContext) => Promise<boolean>;
    } = {},
  ): Promise<SseStream> {
    const stream = this.open(req, res);
    if (opts.recheck) {
      const recheck = opts.recheck;
      let running = false;
      const check = async (): Promise<void> => {
        if (running || stream.closed) return;
        running = true;
        const ok = await this.stillAllowed(req, recheck).catch(() => false);
        running = false;
        if (!ok && !stream.closed) {
          stream.send({ type: 'error', code: 'access_revoked', message: 'You no longer have access to this resource' } as Record<string, unknown>);
          stream.close();
        }
      };
      const timer = setInterval(() => { void check(); }, recheckMs());
      timer.unref?.();
      const off = onScreeningInvalidated(() => { void check(); });
      stream.onClose(() => { clearInterval(timer); off(); });
    }
    try {
      const unsubscribe = await subscribe(channelName, (event) => {
        stream.send(event);
        if (opts.closeWhen?.(event)) stream.close();
      });
      stream.onClose(unsubscribe);
    } catch (err) {
      stream.send({ type: 'error', message: 'Live updates are unavailable' });
      this.logger.error(`subscribe ${channelName} failed: ${(err as Error).message}`);
      stream.close();
      return stream;
    }
    for (const e of opts.initial ?? []) stream.send(e);
    return stream;
  }
}
