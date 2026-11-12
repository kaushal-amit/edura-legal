'use client';
/**
 * API client for the task panes. Office task panes run in iframes / webviews where the web app's
 * session cookie is not sent, so every call carries `Authorization: Bearer <token>` from the pairing
 * flow and deliberately omits cookies (`credentials: 'omit'`), so the harness exercises the bearer path
 * even in a browser that is signed in to Edura.
 */
import { create } from 'zustand';
import { ADDIN_TOKEN_STORAGE_KEY, type MeDTO, type StreamEvent } from '@edura/shared';
import { genericErrorText } from '@/lib/generic-error';

export class AddinApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

let memoryToken: string | null = null;

export function readStoredToken(): string | null {
  try {
    return window.localStorage.getItem(ADDIN_TOKEN_STORAGE_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

function writeStoredToken(token: string | null): void {
  memoryToken = token;
  try {
    if (token) window.localStorage.setItem(ADDIN_TOKEN_STORAGE_KEY, token);
    else window.localStorage.removeItem(ADDIN_TOKEN_STORAGE_KEY);
  } catch { /* storage unavailable: keep it in memory for this session */ }
}

type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

interface AddinAuthState {
  status: AuthStatus;
  token: string | null;
  me: MeDTO | null;
  /** Why the user was signed out (expired, revoked), shown on the connect screen. */
  notice: string | null;
  init(): Promise<void>;
  /** Exchange a pairing code for a token. */
  connect(code: string): Promise<void>;
  signOut(): Promise<void>;
  expired(): void;
}

export const useAddinAuth = create<AddinAuthState>((set, get) => ({
  status: 'loading',
  token: null,
  me: null,
  notice: null,
  async init() {
    const token = readStoredToken();
    if (!token) { set({ status: 'signedOut', token: null, me: null }); return; }
    set({ token });
    try {
      const me = await addinApi.get<MeDTO>('/auth/me');
      set({ status: 'signedIn', me });
    } catch (e) {
      if (e instanceof AddinApiError && e.status === 401) return; // expired() already ran
      // Network trouble: keep the token, show the connect screen with the reason.
      set({ status: 'signedOut', me: null, notice: (e as Error).message });
    }
  },
  async connect(code: string) {
    const res = await fetch('/api/auth/addin/token', {
      method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.trim() }),
    });
    const body = await res.json().catch(() => ({})) as { token?: string; me?: MeDTO; message?: string };
    if (!res.ok || !body.token || !body.me) throw new AddinApiError(res.status, body.message || 'Could not connect. Get a new code and try again.');
    writeStoredToken(body.token);
    set({ status: 'signedIn', token: body.token, me: body.me, notice: null });
  },
  async signOut() {
    const token = get().token;
    if (token) {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'omit', headers: { authorization: `Bearer ${token}` } }).catch(() => undefined);
    }
    writeStoredToken(null);
    set({ status: 'signedOut', token: null, me: null, notice: null });
  },
  expired() {
    writeStoredToken(null);
    set({ status: 'signedOut', token: null, me: null, notice: 'Your add-in session ended (it expired or was revoked). Connect again.' });
  },
}));

function headers(extra?: Record<string, string>): Record<string, string> {
  const token = useAddinAuth.getState().token ?? readStoredToken();
  return { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(extra ?? {}) };
}

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  const body: unknown = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401) useAddinAuth.getState().expired();
    const msg = typeof body === 'object' && body && 'message' in body ? String((body as { message: unknown }).message) : res.statusText || 'Request failed';
    throw new AddinApiError(res.status, msg);
  }
  return body as T;
}

const call = (path: string, init: RequestInit) => fetch('/api' + path, { ...init, credentials: 'omit' });

export const addinApi = {
  get: <T>(path: string) => call(path, { headers: headers() }).then((r) => handle<T>(r)),
  post: <T>(path: string, body?: unknown) => call(path, {
    method: 'POST',
    headers: headers(body === undefined ? undefined : { 'content-type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => handle<T>(r)),
  del: <T = void>(path: string) => call(path, { method: 'DELETE', headers: headers() }).then((r) => handle<T>(r)),
  /** multipart POST (the browser sets the boundary). */
  form: <T>(path: string, form: FormData) => call(path, { method: 'POST', headers: headers(), body: form }).then((r) => handle<T>(r)),
};

/** POST an SSE endpoint (Assist thread messages) and yield its StreamEvents. */
export async function* addinStream(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const res = await call(path, {
    method: 'POST',
    headers: headers({ accept: 'text/event-stream', 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal,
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
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try { yield JSON.parse(data) as StreamEvent; } catch { /* skip */ }
      }
    }
  }
}

export function addinErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return genericErrorText();
}
