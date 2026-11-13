/**
 * Phase 14 — F1: background-safe Assist turns.
 *
 * A walkthrough lost an answer when the browser tab closed: the turn ran with the SSE response's abort signal, so a
 * client disconnect cancelled generation ("(Response stopped.)"). A turn now runs to completion on the server with its
 * own AbortController; only an explicit Stop (POST /threads/:id/stop) aborts it, on whichever API process owns it.
 *
 * While a turn runs, every event is also appended to a short-lived Redis list and published on a per-thread channel,
 * so a returning client (GET /threads/:id/live) replays what it missed and follows the rest of the live stream. Once
 * the turn ends the answer is in Postgres and the live endpoint reports `turn.idle`.
 */
import { Logger } from '@nestjs/common';
import { redisConnection, subscribe } from '@edura/queue';
import type { ActiveAssistTurnDTO, StreamEvent } from '@edura/shared';

const EVENTS = (threadId: string) => 'edura:events:assist:' + threadId;
const BUFFER = (threadId: string) => 'edura:assist:turn:' + threadId + ':events';
const ACTIVE = (threadId: string) => 'edura:assist:turn:' + threadId + ':active';
const STOP_CHANNEL = 'edura:events:assist-stop';
/** The active marker outlives a crashed process by at most this long (it is refreshed while the turn runs). */
const ACTIVE_TTL_S = 120;
const BUFFER_TTL_S = 3600;
const HEARTBEAT_MS = 30_000;

export type SeqEvent = StreamEvent & { seq: number };

interface LocalTurn { controller: AbortController; messageId: string | null; stopped: boolean }
const local = new Map<string, LocalTurn>();
const logger = new Logger('AssistTurns');

let stopListener: Promise<unknown> | null = null;
/** Every API process listens for Stop requests and aborts the turns it owns. */
function ensureStopListener(): Promise<unknown> {
  stopListener ??= subscribe(STOP_CHANNEL, (e) => {
    const threadId = (e as unknown as { threadId?: string }).threadId;
    const t = threadId ? local.get(threadId) : undefined;
    if (t) { t.stopped = true; t.controller.abort(); }
  }).catch((err: Error) => { stopListener = null; logger.warn(`stop listener unavailable: ${err.message}`); });
  return stopListener;
}

export interface AssistTurnHandle {
  readonly signal: AbortSignal;
  /** True once an explicit Stop aborted the turn (a client disconnect never does). */
  readonly stopped: boolean;
  /** Records the event for late subscribers; also forwards it to the live channel. */
  record(e: StreamEvent): void;
  end(): Promise<void>;
}

/** The turn currently generating in a thread, if any. */
export async function activeTurn(threadId: string): Promise<ActiveAssistTurnDTO | null> {
  const raw = await redisConnection().get(ACTIVE(threadId)).catch(() => null);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ActiveAssistTurnDTO>;
    return v.messageId && v.userMessageId && v.startedAt ? (v as ActiveAssistTurnDTO) : null;
  } catch { return null; }
}

export async function beginTurn(threadId: string, userMessageId: string): Promise<AssistTurnHandle> {
  await ensureStopListener();
  const r = redisConnection();
  const controller = new AbortController();
  const turn: LocalTurn = { controller, messageId: null, stopped: false };
  local.set(threadId, turn);
  const startedAt = new Date().toISOString();
  let seq = 0;
  const marker = () => JSON.stringify({ messageId: turn.messageId ?? '', userMessageId, startedAt });
  await r.multi().del(BUFFER(threadId)).set(ACTIVE(threadId), marker(), 'EX', ACTIVE_TTL_S).exec().catch(() => undefined);
  const heartbeat = setInterval(() => { void r.expire(ACTIVE(threadId), ACTIVE_TTL_S).catch(() => undefined); }, HEARTBEAT_MS);
  heartbeat.unref?.();
  let ended = false;
  return {
    signal: controller.signal,
    get stopped() { return turn.stopped; },
    record(e) {
      if (ended) return;
      const json = JSON.stringify({ ...e, seq: ++seq });
      const m = r.multi().rpush(BUFFER(threadId), json).expire(BUFFER(threadId), BUFFER_TTL_S);
      if (e.type === 'message.start') {
        turn.messageId = e.messageId;
        m.set(ACTIVE(threadId), marker(), 'EX', ACTIVE_TTL_S);
      }
      // One connection, so the list and the channel see events in order.
      void m.publish(EVENTS(threadId), json).exec().catch(() => undefined);
    },
    async end() {
      if (ended) return;
      ended = true;
      clearInterval(heartbeat);
      if (local.get(threadId) === turn) local.delete(threadId);
      await r.multi().del(ACTIVE(threadId)).expire(BUFFER(threadId), 60).exec().catch(() => undefined);
    },
  };
}

/** Explicit Stop: aborts the turn here, or asks the process that owns it. */
export async function stopTurn(threadId: string): Promise<boolean> {
  const t = local.get(threadId);
  if (t) { t.stopped = true; t.controller.abort(); return true; }
  if (!(await activeTurn(threadId))) return false;
  await redisConnection().publish(STOP_CHANNEL, JSON.stringify({ type: 'assist.stop', threadId })).catch(() => undefined);
  return true;
}

/**
 * Follow a running turn: events already emitted (replayed from the buffer), then the live ones, without gaps or
 * duplicates. Returns an unsubscribe function.
 */
export async function followTurn(threadId: string, send: (e: SeqEvent) => void): Promise<() => Promise<void>> {
  let last = 0;
  let replaying = true;
  const early: SeqEvent[] = [];
  const deliver = (e: SeqEvent) => { if (e.seq > last) { last = e.seq; send(e); } };
  const off = await subscribe(EVENTS(threadId), (e) => {
    const ev = e as SeqEvent;
    if (replaying) early.push(ev); else deliver(ev);
  });
  const past = await redisConnection().lrange(BUFFER(threadId), 0, -1).catch(() => [] as string[]);
  for (const raw of past) {
    try { deliver(JSON.parse(raw) as SeqEvent); } catch { /* skip */ }
  }
  for (const e of early.sort((a, b) => a.seq - b.seq)) deliver(e);
  replaying = false;
  return off;
}
