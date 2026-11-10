'use client';
import { useEffect, useRef } from 'react';
import { streamEvents } from '@/lib/api';

/**
 * Subscribe to a long-lived GET SSE endpoint. Reconnects with backoff while `enabled`.
 * Events are passed through untyped because some channels (e.g. file.status) are not
 * part of the StreamEvent union.
 */
export function useEventStream(path: string | null, onEvent: (e: Record<string, unknown> & { type: string }) => void, enabled = true) {
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!path || !enabled) return;
    const ctrl = new AbortController();
    let stopped = false;
    (async () => {
      let delay = 1000;
      while (!stopped) {
        const started = Date.now();
        try {
          for await (const ev of streamEvents(path, { method: 'GET', signal: ctrl.signal })) {
            if (stopped) break;
            handler.current(ev as unknown as Record<string, unknown> & { type: string });
          }
        } catch {
          /* aborted or network error: fall through to reconnect */
        }
        if (stopped) break;
        // Reset backoff if the connection was healthy for a while.
        delay = Date.now() - started > 10_000 ? 1000 : Math.min(delay * 2, 15_000);
        await new Promise((r) => setTimeout(r, delay));
      }
    })();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, [path, enabled]);
}
