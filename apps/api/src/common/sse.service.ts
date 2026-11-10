import { Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { subscribe } from '@edura/queue';
import type { StreamEvent } from '@edura/shared';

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

  /** Opens an SSE stream that relays every event published on a Redis channel until the client leaves. */
  async relay(
    req: Request,
    res: Response,
    channelName: string,
    opts: { initial?: Array<StreamEvent | Record<string, unknown>>; closeWhen?: (e: StreamEvent) => boolean } = {},
  ): Promise<SseStream> {
    const stream = this.open(req, res);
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
