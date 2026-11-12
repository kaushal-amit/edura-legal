// @edura/sdk — a small typed client for the Edura Legal public API (/api/v1).
// Types come from the generated OpenAPI document (src/schema.ts, `pnpm --filter @edura/sdk generate`).
import type { components, operations } from './schema.js';

export type { components, operations, paths } from './schema.js';
export { verifyWebhook, signWebhook, WebhookVerificationError, type WebhookEvent } from './webhooks.js';

type S = components['schemas'];
export type Me = S['Me'];
export type Citation = S['Citation'];
export type Project = S['Project'];
export type EduraFile = S['File'];
export type FileText = S['FileText'];
export type Message = S['Message'];
export type Thread = S['Thread'];
export type AssistAnswer = S['AssistAnswer'];
export type Grid = S['Grid'];
export type GridSummary = S['GridSummary'];
export type Contract = S['Contract'];
export type ContractSummary = S['ContractSummary'];
export type ContractFinding = S['ContractFinding'];
export type IntakeRequestType = S['IntakeRequestType'];
export type IntakeRequest = S['IntakeRequest'];
export type ResearchRun = S['ResearchRun'];
export type AgentRun = S['AgentRun'];
export type EduraDocument = S['Document'];
export type EduraEvent = S['Event'];
export type EventPage = S['EventPage'];
// Phase 11 — B3
export type SearchHit = S['SearchHit'];
export type ProjectMember = S['ProjectMember'];
export type ClientMatter = S['ClientMatter'];
export type AuditEvent = S['AuditEvent'];
export type AuditPage = S['AuditPage'];
export type AuditRange = S['AuditRange'];
export type IntakeComment = S['IntakeComment'];
export type AddProjectMemberInput = S['AddProjectMemberRequest'];
export type UpsertClientMatterInput = S['UpsertClientMatterRequest'];
export type UpdateIntakeInput = S['UpdateIntakeRequest'];
export type ApiErrorBody = S['Error'];
export type ApiErrorType = ApiErrorBody['error']['type'];

export type CreateProjectInput = S['CreateProjectRequest'];
export type AskInput = Omit<S['AskRequest'], 'stream'>;
export type CreateGridInput = S['CreateGridRequest'];
export type RunReviewInput = S['RunReviewRequest'];
export type CreateIntakeInput = S['CreateIntakeRequest'];
export type CreateResearchRunInput = S['CreateResearchRunRequest'];
export type CreateAgentRunInput = S['CreateAgentRunRequest'];
export type ApproveAgentRunInput = S['ApproveAgentRunRequest'];

/** Server-Sent Events of a streamed answer. */
export type AssistStreamEvent =
  | { type: 'message.start'; messageId: string }
  | { type: 'status'; label: string }
  | { type: 'text.delta'; text: string }
  | { type: 'citation'; citation: Citation }
  | { type: 'message.done'; message: Message }
  | { type: 'error'; error: { type: ApiErrorType; message: string } };

/** A file to upload: bytes (or a Blob / File) and a name. */
export interface UploadInput { name: string; data: Blob | Uint8Array | ArrayBuffer | string; type?: string }

export interface EduraClientOptions {
  /** `edk_live_…` (Settings → API keys). */
  apiKey: string;
  /** The API base, including `/api`. Default: EDURA_API_URL or http://localhost:4000/api. */
  baseUrl?: string;
  /** Custom fetch (tests, proxies). */
  fetch?: typeof fetch;
  /** Retries after a 429 (honouring Retry-After) or a network error. Default 2. */
  maxRetries?: number;
  /** Per-request timeout in ms (not applied to streams). Default 60 000. */
  timeoutMs?: number;
}

export interface RateLimit { limit: number; remaining: number; reset: number }

export class EduraApiError extends Error {
  readonly status: number;
  readonly type: ApiErrorType | 'network_error';
  readonly details: unknown;
  readonly retryAfter: number | null;
  constructor(status: number, type: EduraApiError['type'], message: string, details?: unknown, retryAfter: number | null = null) {
    super(message);
    this.name = 'EduraApiError';
    this.status = status;
    this.type = type;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;
interface RequestOptions { body?: unknown; query?: Query; form?: FormData; signal?: AbortSignal; stream?: boolean }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];

function toBlob(u: UploadInput): Blob {
  if (u.data instanceof Blob) return u.data;
  const part = typeof u.data === 'string' ? u.data : u.data instanceof ArrayBuffer ? new Uint8Array(u.data) : u.data;
  return new Blob([part as BlobPart], { type: u.type ?? 'application/octet-stream' });
}

/** Parses a text/event-stream body into JSON events. */
export async function* parseSse<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (data) yield JSON.parse(data) as T;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export class EduraClient {
  readonly baseUrl: string;
  /** Rate-limit headers of the last response. */
  lastRateLimit: RateLimit | null = null;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(opts: EduraClientOptions) {
    if (!opts.apiKey?.startsWith('edk_')) throw new Error('EduraClient: apiKey must be an Edura API key (edk_live_…)');
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? env('EDURA_API_URL') ?? 'http://localhost:4000/api').replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.maxRetries = opts.maxRetries ?? 2;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  /** Low-level call: `/v1/...` path, JSON in and out, `{error}` bodies thrown as EduraApiError. */
  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.raw(method, path, opts);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  private async raw(method: string, path: string, opts: RequestOptions): Promise<Response> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, Accept: opts.stream ? 'text/event-stream' : 'application/json' };
    let body: BodyInit | undefined;
    if (opts.form) body = opts.form;
    else if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body); }

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        const signal = opts.signal ?? (opts.stream ? undefined : AbortSignal.timeout(this.timeoutMs));
        res = await this.fetchImpl(url, { method, headers, body, signal });
      } catch (err) {
        if (attempt < this.maxRetries && method === 'GET') { await sleep(500 * 2 ** attempt); continue; }
        throw new EduraApiError(0, 'network_error', `Cannot reach ${url.host}: ${(err as Error).message}`);
      }
      const limit = res.headers.get('x-ratelimit-limit');
      if (limit) {
        this.lastRateLimit = { limit: Number(limit), remaining: Number(res.headers.get('x-ratelimit-remaining') ?? 0), reset: Number(res.headers.get('x-ratelimit-reset') ?? 0) };
      }
      if (res.ok) return res;
      const retryAfter = res.headers.get('retry-after') ? Number(res.headers.get('retry-after')) : null;
      if (res.status === 429 && attempt < this.maxRetries) { await sleep(Math.min(60, retryAfter ?? 1) * 1000); continue; }
      let parsed: Partial<ApiErrorBody> | null = null;
      try { parsed = (await res.json()) as ApiErrorBody; } catch { /* not JSON */ }
      const e = parsed?.error;
      throw new EduraApiError(res.status, e?.type ?? 'api_error', e?.message ?? `HTTP ${res.status}`, e?.details, retryAfter);
    }
  }

  me(): Promise<Me> { return this.request('GET', '/v1/me'); }

  readonly projects = {
    list: async (): Promise<Project[]> => (await this.request<{ data: Project[] }>('GET', '/v1/projects')).data,
    create: (input: CreateProjectInput): Promise<Project> => this.request('POST', '/v1/projects', { body: input }),
    get: (id: string): Promise<Project> => this.request('GET', `/v1/projects/${encodeURIComponent(id)}`),
    // Phase 11 — B3
    /** Semantic (hybrid) search over the project's ready files. */
    search: async (id: string, query: string, opts: { limit?: number } = {}): Promise<SearchHit[]> =>
      (await this.request<{ data: SearchHit[] }>('POST', `/v1/projects/${encodeURIComponent(id)}/search`, { body: { query, limit: opts.limit ?? 10 } })).data,
    /** Moves the project (and its files) to the recycle bin. */
    delete: (id: string): Promise<void> => this.request('DELETE', `/v1/projects/${encodeURIComponent(id)}`),
    members: async (id: string): Promise<ProjectMember[]> =>
      (await this.request<{ data: ProjectMember[] }>('GET', `/v1/projects/${encodeURIComponent(id)}/members`)).data,
    addMember: async (id: string, input: Partial<AddProjectMemberInput>): Promise<ProjectMember[]> =>
      (await this.request<{ data: ProjectMember[] }>('POST', `/v1/projects/${encodeURIComponent(id)}/members`, { body: input })).data,
    removeMember: async (id: string, principalType: 'user' | 'group' | 'workspace', principalId: string): Promise<ProjectMember[]> =>
      (await this.request<{ data: ProjectMember[] }>('DELETE', `/v1/projects/${encodeURIComponent(id)}/members/${principalType}/${encodeURIComponent(principalId)}`)).data,
  };

  // Phase 11 — B3: client-matter sync (admin keys) and the audit log (admin keys with the sensitive-exports capability).
  readonly clientMatters = {
    list: async (q: { q?: string } = {}): Promise<ClientMatter[]> => (await this.request<{ data: ClientMatter[] }>('GET', '/v1/client-matters', { query: q })).data,
    upsert: (input: UpsertClientMatterInput): Promise<ClientMatter> => this.request('PUT', '/v1/client-matters', { body: input }),
    delete: (id: string): Promise<void> => this.request('DELETE', `/v1/client-matters/${encodeURIComponent(id)}`),
  };

  readonly audit = {
    query: (q: { action?: string; userId?: string; resourceType?: string; resourceId?: string; from?: string; to?: string; cursor?: string; limit?: number } = {}): Promise<AuditPage> =>
      this.request('GET', '/v1/audit/events', { query: q }),
    range: (): Promise<AuditRange> => this.request('GET', '/v1/audit/range'),
  };

  readonly files = {
    list: async (projectId: string, opts: { q?: string } = {}): Promise<EduraFile[]> =>
      (await this.request<{ data: EduraFile[] }>('GET', `/v1/projects/${encodeURIComponent(projectId)}/files`, { query: opts })).data,
    /** Uploads one or more files to a project; ingestion runs in the background (see `waitUntilReady`). */
    upload: async (projectId: string, files: UploadInput | UploadInput[]): Promise<EduraFile[]> => {
      const form = new FormData();
      for (const f of Array.isArray(files) ? files : [files]) form.append('files', toBlob(f), f.name);
      return (await this.request<{ data: EduraFile[] }>('POST', `/v1/projects/${encodeURIComponent(projectId)}/files`, { form })).data;
    },
    get: (id: string): Promise<EduraFile> => this.request('GET', `/v1/files/${encodeURIComponent(id)}`),
    text: (id: string): Promise<FileText> => this.request('GET', `/v1/files/${encodeURIComponent(id)}/text`),
    delete: (id: string): Promise<void> => this.request('DELETE', `/v1/files/${encodeURIComponent(id)}`), // Phase 11 — B3
    /** Polls until the file is `ready` (resolves) or `failed` (throws). */
    waitUntilReady: async (id: string, opts: { timeoutMs?: number; intervalMs?: number } = {}): Promise<EduraFile> => {
      const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
      for (;;) {
        const f = await this.files.get(id);
        if (f.status === 'ready') return f;
        if (f.status === 'failed') throw new EduraApiError(422, 'unprocessable', f.error ?? 'File processing failed');
        if (Date.now() > deadline) throw new EduraApiError(408, 'api_error', `File ${id} is still ${f.status}`);
        await sleep(opts.intervalMs ?? 2_000);
      }
    },
  };

  readonly threads = {
    create: (input: { title?: string } = {}): Promise<Thread> => this.request('POST', '/v1/threads', { body: input }),
    get: (id: string): Promise<Thread> => this.request('GET', `/v1/threads/${encodeURIComponent(id)}`),
    /** Asks in a thread and waits for the full cited answer. */
    ask: (threadId: string, input: AskInput): Promise<AssistAnswer> =>
      this.request('POST', `/v1/threads/${encodeURIComponent(threadId)}/messages`, { body: { ...input, stream: false } }),
    /** Asks in a thread and streams the answer (ends with `message.done` or `error`). */
    stream: (threadId: string, input: AskInput, opts: { signal?: AbortSignal } = {}): AsyncGenerator<AssistStreamEvent> => {
      const self = this;
      return (async function* () {
        const res = await self.raw('POST', `/v1/threads/${encodeURIComponent(threadId)}/messages`, { body: { ...input, stream: true }, stream: true, signal: opts.signal });
        if (!res.body) return;
        yield* parseSse<AssistStreamEvent>(res.body);
      })();
    },
  };

  readonly assist = {
    /** One-shot question: creates a thread and returns the answer (keep `threadId` to follow up). */
    ask: async (input: AskInput & { title?: string }): Promise<AssistAnswer> => {
      const { title, ...rest } = input;
      const thread = await this.threads.create({ title });
      return this.threads.ask(thread.id, rest);
    },
  };

  readonly grids = {
    list: async (projectId: string): Promise<GridSummary[]> =>
      (await this.request<{ data: GridSummary[] }>('GET', `/v1/projects/${encodeURIComponent(projectId)}/grids`)).data,
    create: (input: CreateGridInput): Promise<Grid> => this.request('POST', '/v1/grids', { body: input }),
    get: (id: string): Promise<Grid> => this.request('GET', `/v1/grids/${encodeURIComponent(id)}`),
  };

  readonly contracts = {
    list: async (q: { status?: string; projectId?: string; matterId?: string } = {}): Promise<ContractSummary[]> =>
      (await this.request<{ data: ContractSummary[] }>('GET', '/v1/contracts', { query: q })).data,
    upload: (input: { file: UploadInput; title?: string; playbookId?: string; projectId?: string; matterId?: string; autoReview?: boolean }): Promise<Contract> => {
      const form = new FormData();
      form.append('files', toBlob(input.file), input.file.name);
      for (const k of ['title', 'playbookId', 'projectId', 'matterId'] as const) if (input[k]) form.append(k, input[k]!);
      if (input.autoReview) form.append('autoReview', 'true');
      return this.request('POST', '/v1/contracts', { form });
    },
    get: (id: string): Promise<Contract> => this.request('GET', `/v1/contracts/${encodeURIComponent(id)}`),
    review: (id: string, input: RunReviewInput = {}): Promise<{ pending: number }> =>
      this.request('POST', `/v1/contracts/${encodeURIComponent(id)}/review`, { body: input }),
    findings: async (id: string): Promise<ContractFinding[]> =>
      (await this.request<{ data: ContractFinding[] }>('GET', `/v1/contracts/${encodeURIComponent(id)}/findings`)).data,
  };

  readonly intake = {
    types: async (): Promise<IntakeRequestType[]> => (await this.request<{ data: IntakeRequestType[] }>('GET', '/v1/intake/types')).data,
    list: async (): Promise<IntakeRequest[]> => (await this.request<{ data: IntakeRequest[] }>('GET', '/v1/intake/requests')).data,
    create: (input: CreateIntakeInput): Promise<{ id: string; reference: string }> => this.request('POST', '/v1/intake/requests', { body: input }),
    get: (id: string): Promise<IntakeRequest> => this.request('GET', `/v1/intake/requests/${encodeURIComponent(id)}`),
    // Phase 11 — B3
    update: (id: string, input: UpdateIntakeInput): Promise<IntakeRequest> => this.request('PATCH', `/v1/intake/requests/${encodeURIComponent(id)}`, { body: input }),
    comments: async (id: string): Promise<IntakeComment[]> =>
      (await this.request<{ data: IntakeComment[] }>('GET', `/v1/intake/requests/${encodeURIComponent(id)}/comments`)).data,
    comment: (id: string, input: { body: string; internal?: boolean }): Promise<IntakeComment> =>
      this.request('POST', `/v1/intake/requests/${encodeURIComponent(id)}/comments`, { body: input }),
  };

  readonly research = {
    list: async (): Promise<ResearchRun[]> => (await this.request<{ data: ResearchRun[] }>('GET', '/v1/research/runs')).data,
    create: (input: CreateResearchRunInput): Promise<ResearchRun> => this.request('POST', '/v1/research/runs', { body: input }),
    get: (id: string): Promise<ResearchRun> => this.request('GET', `/v1/research/runs/${encodeURIComponent(id)}`),
    approve: (id: string): Promise<ResearchRun> => this.request('POST', `/v1/research/runs/${encodeURIComponent(id)}/approve`),
  };

  readonly agents = {
    list: async (): Promise<AgentRun[]> => (await this.request<{ data: AgentRun[] }>('GET', '/v1/agents/runs')).data,
    create: (input: CreateAgentRunInput): Promise<AgentRun> => this.request('POST', '/v1/agents/runs', { body: input }),
    get: (id: string): Promise<AgentRun> => this.request('GET', `/v1/agents/runs/${encodeURIComponent(id)}`),
    approve: (id: string, input: ApproveAgentRunInput = {}): Promise<AgentRun> => this.request('POST', `/v1/agents/runs/${encodeURIComponent(id)}/approve`, { body: input }),
    cancel: (id: string): Promise<AgentRun> => this.request('POST', `/v1/agents/runs/${encodeURIComponent(id)}/cancel`),
  };

  readonly documents = {
    list: async (q: { projectId?: string; matterId?: string } = {}): Promise<EduraDocument[]> =>
      (await this.request<{ data: EduraDocument[] }>('GET', '/v1/documents', { query: q })).data,
    get: (id: string): Promise<EduraDocument> => this.request('GET', `/v1/documents/${encodeURIComponent(id)}`),
  };

  readonly events = {
    list: (q: { after?: string | null; types?: string[]; limit?: number } = {}): Promise<EventPage> =>
      this.request('GET', '/v1/events', { query: { after: q.after ?? undefined, types: q.types?.join(','), limit: q.limit } }),
    /** Every event after `after`, page by page, until caught up. Returns the cursor to resume from. */
    drain: async (after: string | null, onEvent: (e: EduraEvent) => void | Promise<void>, q: { types?: string[] } = {}): Promise<string | null> => {
      let cursor = after;
      for (;;) {
        const page = await this.events.list({ after: cursor, types: q.types, limit: 200 });
        for (const e of page.data) await onEvent(e);
        cursor = page.nextCursor;
        if (page.data.length < 200) return cursor;
      }
    },
  };
}
