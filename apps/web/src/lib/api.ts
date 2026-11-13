import type { StreamEvent } from '@edura/shared';
import { matterContextHeaders } from './matter-context';

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}

async function handle<T>(res: Response, method = 'GET'): Promise<T> {
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = typeof body === 'object' && body && 'message' in body ? String((body as { message: unknown }).message) : res.statusText;
    if (res.status === 401 && typeof window !== 'undefined' && !location.pathname.startsWith('/login') && !location.pathname.startsWith('/signup')) {
      location.href = '/login?next=' + encodeURIComponent(location.pathname);
    }
    // Phase 11 — B1: plan refusals (402 + billing code) are broadcast for the upgrade prompt (components/billing).
    if (res.status === 402 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('edura:billing-limit', { detail: { method, body } }));
    }
    throw new ApiError(res.status, msg, body);
  }
  return body as T;
}

/** Typed JSON client for the Edura API (proxied same-origin at /api). */
export const api = {
  get: <T>(path: string) => fetch('/api' + path, { credentials: 'include' }).then((r) => handle<T>(r)),
  post: <T>(path: string, body?: unknown) =>
    fetch('/api' + path, {
      method: 'POST', credentials: 'include',
      // Phase 14 — M: inside a matter context, new work is linked to the matter (the API ignores it elsewhere).
      headers: { ...matterContextHeaders(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => handle<T>(r, 'POST')),
  put: <T>(path: string, body: unknown) =>
    fetch('/api' + path, { method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => handle<T>(r, 'PUT')),
  patch: <T>(path: string, body: unknown) =>
    fetch('/api' + path, { method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => handle<T>(r, 'PATCH')),
  del: <T = void>(path: string) => fetch('/api' + path, { method: 'DELETE', credentials: 'include' }).then((r) => handle<T>(r, 'DELETE')),
  /** multipart upload; field name "files" (multiple). */
  upload: async <T>(path: string, files: File[], extra?: Record<string, string>): Promise<T> => {
    const send = (passwords: Record<string, string>) => {
      const fd = new FormData();
      files.forEach((f) => fd.append('files', f));
      Object.entries(extra ?? {}).forEach(([k, v]) => fd.append(k, v));
      // Phase 8 — I: passwords of protected files, sent for this request only (the server never stores them).
      if (Object.keys(passwords).length) fd.append('passwords', JSON.stringify(passwords));
      return fetch('/api' + path, { method: 'POST', credentials: 'include', headers: matterContextHeaders(), body: fd }).then((r) => handle<T>(r, 'POST'));
    };
    let passwords: Record<string, string> = {};
    for (let attempt = 0; ; attempt++) {
      try {
        return await send(passwords);
      } catch (e) {
        const d = e instanceof ApiError ? (e.details as { details?: { code?: string; fileName?: string; fileNames?: string[] } } | undefined)?.details : undefined;
        const needsPassword = e instanceof ApiError && e.status === 422 && (d?.code === 'password_required' || d?.code === 'password_incorrect');
        if (!needsPassword || typeof window === 'undefined' || attempt >= 3) throw e;
        const { askFilePasswords } = await import('./password-prompt');
        const answer = await askFilePasswords(d?.fileNames ?? (d?.fileName ? [d.fileName] : []), d?.code === 'password_incorrect');
        if (!answer) throw e; // cancelled
        passwords = { ...passwords, ...answer };
      }
    }
  },
  /** URL for direct downloads (export, file content). */
  url: (path: string) => '/api' + path,
};

/**
 * POST (or GET) an endpoint that responds with text/event-stream and yield parsed StreamEvents.
 * Abort with the provided signal.
 */
export async function* streamEvents(
  path: string,
  opts: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {},
): AsyncGenerator<StreamEvent> {
  const res = await fetch('/api' + path, {
    method: opts.method ?? 'POST',
    credentials: 'include',
    headers: { accept: 'text/event-stream', ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    await handle(res);
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data && data !== '[DONE]') {
            try { yield JSON.parse(data) as StreamEvent; } catch { /* skip */ }
          }
        }
      }
    }
  }
}
