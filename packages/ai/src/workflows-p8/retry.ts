// Phase 8 — F: retry policy for agent-run steps. Transient model and connector failures (rate limits, overloads,
// timeouts, dropped connections, 5xx) are retried with exponential backoff; every retry is recorded on the run.
import { DEFAULT_RETRY_POLICY, RetryPolicySchema, retryDelay, type RetryPolicy, type StepAttemptDTO } from '@edura/shared';
import { PolicyBlockedError, UsageLimitError } from '../llm/index.js';

const TRANSIENT_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
const TRANSIENT_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNABORTED']);
const TRANSIENT_TEXT = /\b(overloaded|rate[ -]?limit(ed)?|too many requests|timed? ?out|timeout|temporarily unavailable|service unavailable|bad gateway|gateway timeout|socket hang up|connection (reset|refused|closed|error)|network error|fetch failed|try again)\b/i;

/** Thrown by code that knows a failure is transient (e.g. a connector call that failed for a network reason). */
export class TransientStepError extends Error {
  constructor(message: string) { super(message); this.name = 'TransientStepError'; }
}

/** Whether an error is worth retrying. Policy blocks, usage limits, cancellations and validation errors are not. */
export function isTransientError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof PolicyBlockedError || err instanceof UsageLimitError) return false;
  if (err instanceof TransientStepError) return true;
  const e = err as { name?: string; status?: number; statusCode?: number; code?: string; cause?: unknown; message?: string; error?: { type?: string } };
  if (e.name === 'AbortError' || e.name === 'ZodError') return false;
  const status = e.status ?? e.statusCode;
  if (typeof status === 'number') return TRANSIENT_STATUS.has(status);
  if (e.code && TRANSIENT_CODES.has(e.code)) return true;
  if (e.error?.type === 'overloaded_error' || e.error?.type === 'rate_limit_error' || e.error?.type === 'api_error') return true;
  if (e.name === 'APIConnectionError' || e.name === 'APIConnectionTimeoutError' || e.name === 'InternalServerError' || e.name === 'RateLimitError') return true;
  if (e.cause && e.cause !== err && isTransientError(e.cause)) return true;
  return TRANSIENT_TEXT.test(String(e.message ?? ''));
}

/** The policy for a run: the workflow's own, else the default (AGENT_RETRY_* env vars may override the default). */
export function resolveRetryPolicy(p: Partial<RetryPolicy> | null | undefined): RetryPolicy {
  const env = (k: string) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : undefined);
  const base = RetryPolicySchema.parse({
    ...DEFAULT_RETRY_POLICY,
    ...(env('AGENT_RETRY_MAX_ATTEMPTS') !== undefined ? { maxAttempts: env('AGENT_RETRY_MAX_ATTEMPTS') } : {}),
    ...(env('AGENT_RETRY_BACKOFF_MS') !== undefined ? { backoffMs: env('AGENT_RETRY_BACKOFF_MS') } : {}),
  });
  const parsed = RetryPolicySchema.safeParse({ ...base, ...(p ?? {}) });
  return parsed.success ? parsed.data : base;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  if (ms <= 0) return resolve();
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/**
 * Run `fn`, retrying transient failures per the policy. `onRetry` is awaited before each wait (record it on the run).
 * Returns the result and the recorded attempts; rethrows the last error when attempts are exhausted or the error is
 * not transient (the error carries `attempts`).
 */
export async function withRetry<T>(
  policy: RetryPolicy, fn: (attempt: number) => Promise<T>,
  opts: { onRetry?: (a: StepAttemptDTO) => void | Promise<void>; shouldStop?: () => Promise<boolean>; signal?: AbortSignal; random?: () => number } = {},
): Promise<{ value: T; attempts: StepAttemptDTO[] }> {
  const attempts: StepAttemptDTO[] = [];
  for (let attempt = 1; ; attempt++) {
    try {
      return { value: await fn(attempt), attempts };
    } catch (err) {
      const transient = isTransientError(err);
      const last = attempt >= policy.maxAttempts || !transient || !!opts.signal?.aborted || (opts.shouldStop ? await opts.shouldStop() : false);
      const delayMs = last ? 0 : retryDelay(policy, attempt, (opts.random ?? Math.random)());
      const rec: StepAttemptDTO = { attempt, error: (err instanceof Error ? err.message : String(err)).slice(0, 500), transient, delayMs, at: new Date().toISOString() };
      attempts.push(rec);
      if (last) { try { (err as { attempts?: StepAttemptDTO[] }).attempts = attempts; } catch { /* frozen */ } throw err; }
      await opts.onRetry?.(rec);
      await sleep(delayMs, opts.signal);
    }
  }
}
