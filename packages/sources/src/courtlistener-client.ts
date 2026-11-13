/**
 * CourtListener REST v4 client for the citator: citation lookup, the opinions-cited graph, and opinion /
 * cluster / docket detail. Every request goes to `baseUrl` (default https://www.courtlistener.com), so tests
 * point it at a local fake server. CourtListener has no treatment data (overruled, followed, …): callers
 * derive treatment from the citing opinions' text.
 *
 * Endpoints used (see docs/research/05-phase4-features.md §5):
 * - POST /api/rest/v4/citation-lookup/  form field `text` (≤ 64,000 chars), returns one entry per citation
 * - GET  /api/rest/v4/opinions-cited/?cited_opinion=<id>  edges { citing_opinion, cited_opinion, depth }
 * - GET  /api/rest/v4/opinions/<id>/, /clusters/<id>/, /dockets/<id>/
 */
import { htmlToPlain } from './http.js';
import { scopedCourtListenerToken } from './caselaw-p14.js';

export const COURTLISTENER_DEFAULT_BASE = 'https://www.courtlistener.com';
/** The citation-lookup API accepts at most this many characters of text per request. */
export const CITATION_LOOKUP_MAX_CHARS = 64_000;

/** The workspace's token inside withCaseLawScope (Phase 14 — P3), else the server-wide COURTLISTENER_TOKEN. */
export function courtListenerToken(): string {
  const scoped = scopedCourtListenerToken();
  if (scoped !== undefined) return scoped.trim();
  return instanceCourtListenerToken();
}
/** The server-wide token from the environment (the fallback for workspaces without their own). */
export function instanceCourtListenerToken(): string {
  return process.env.COURTLISTENER_TOKEN?.trim() ?? '';
}
export function courtListenerBaseUrl(): string {
  return (process.env.COURTLISTENER_BASE_URL?.trim() || COURTLISTENER_DEFAULT_BASE).replace(/\/+$/, '');
}

export class CourtListenerError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** A cluster (a decision) as the API returns it, reduced to what the citator uses. */
export interface ClCluster {
  id: number;
  caseName: string;
  caseNameShort: string;
  dateFiled: string | null;
  /** Absolute courtlistener URL of the decision. */
  url: string;
  /** "550 U.S. 544" style strings (all parallel citations). */
  citations: string[];
  /** Opinion ids of the cluster (lead opinion first, as listed by the API). */
  opinionIds: number[];
  docketId: number | null;
  precedentialStatus: string | null;
}

export type ClLookupStatus = 200 | 300 | 400 | 404 | 429 | number;

export interface ClCitationMatch {
  /** The citation as written in the text. */
  citation: string;
  normalized: string[];
  start: number;
  end: number;
  status: ClLookupStatus;
  error: string;
  clusters: ClCluster[];
}

export interface ClCitingEdge { citingOpinionId: number; depth: number }

export interface ClOpinion {
  id: number;
  clusterId: number | null;
  /** Plain text of the opinion (from plain_text or the HTML / XML variants). */
  text: string;
  url: string;
}

export interface ClCaseInfo extends ClCluster { court: string; courtId: string }

export interface CourtListenerClientOptions {
  baseUrl?: string;
  token?: string;
  timeoutMs?: number;
  /** Minimum spacing between request starts (politeness; default 250 ms for the real host, 0 otherwise). */
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

interface RawCluster {
  id?: number;
  case_name?: string; case_name_short?: string; case_name_full?: string;
  date_filed?: string | null;
  absolute_url?: string;
  citations?: ({ volume?: number | string; reporter?: string; page?: number | string } | string)[];
  sub_opinions?: (string | number)[];
  docket?: string | number | null; docket_id?: number | null;
  precedential_status?: string | null;
}
interface RawLookup {
  citation?: string; normalized_citations?: string[]; start_index?: number; end_index?: number;
  status?: number; error_message?: string; clusters?: RawCluster[];
}
interface RawOpinion {
  id?: number; cluster?: string | number | null; cluster_id?: number | null; absolute_url?: string;
  plain_text?: string; html_with_citations?: string; html?: string; html_lawbox?: string; html_columbia?: string; xml_harvard?: string;
}
interface RawEdge { citing_opinion?: string | number; cited_opinion?: string | number; depth?: number }
interface RawPage<T> { next?: string | null; results?: T[]; count?: number | string }

/** Last numeric path segment of an API URL ("…/opinions/123/" → 123), or the number itself. */
export function idFromRef(ref: unknown): number | null {
  if (typeof ref === 'number' && Number.isFinite(ref)) return ref;
  if (typeof ref !== 'string') return null;
  const m = /(\d+)\/?(?:\?.*)?$/.exec(ref.trim());
  return m ? Number(m[1]) : null;
}

function citationString(c: NonNullable<RawCluster['citations']>[number]): string | null {
  if (typeof c === 'string') return c.trim() || null;
  if (!c || c.volume == null || !c.reporter || c.page == null) return null;
  return `${c.volume} ${c.reporter} ${c.page}`;
}

export class CourtListenerClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private lastStart = 0;
  private readonly courtCache = new Map<number, { courtId: string; court: string }>();

  constructor(opts: CourtListenerClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? courtListenerBaseUrl()).replace(/\/+$/, '');
    this.token = (opts.token ?? courtListenerToken()).trim();
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.minIntervalMs = opts.minIntervalMs ?? (this.baseUrl === COURTLISTENER_DEFAULT_BASE ? 250 : 0);
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a));
  }

  /** The v4 API rejects anonymous requests, so a token is required for every call. */
  get configured(): boolean { return this.token.length > 0; }

  /** Turn a URL from an API response (`next`, resource URLs) into one on our base URL: same path and query. */
  private onBase(url: string): string {
    try {
      const u = new URL(url, this.baseUrl);
      return `${this.baseUrl}${u.pathname}${u.search}`;
    } catch {
      return `${this.baseUrl}/`;
    }
  }

  private async request<T>(path: string, init: { method?: string; form?: Record<string, string> } = {}): Promise<T> {
    if (!this.configured) throw new CourtListenerError('Case law is not connected (CourtListener needs an API token)', 401);
    if (this.minIntervalMs > 0) {
      const now = Date.now();
      const at = Math.max(now, this.lastStart + this.minIntervalMs);
      this.lastStart = at;
      if (at > now) await new Promise((r) => setTimeout(r, at - now));
    }
    const url = path.startsWith('http') ? this.onBase(path) : `${this.baseUrl}${path}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method: init.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Token ${this.token}`,
          ...(init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: init.form ? new URLSearchParams(init.form).toString() : undefined,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new CourtListenerError(`CourtListener HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`, res.status);
      }
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof CourtListenerError) throw err;
      throw new CourtListenerError(`CourtListener request failed: ${err instanceof Error ? err.message : String(err)}`, 0);
    } finally {
      clearTimeout(timer);
    }
  }

  mapCluster(raw: RawCluster): ClCluster {
    const name = raw.case_name || raw.case_name_full || 'Unnamed case';
    return {
      id: Number(raw.id ?? 0),
      caseName: name,
      caseNameShort: raw.case_name_short || name.split(/\s+v\.?\s+/i)[0]!.trim(),
      dateFiled: raw.date_filed ?? null,
      url: raw.absolute_url ? `${COURTLISTENER_DEFAULT_BASE}${raw.absolute_url.startsWith('/') ? '' : '/'}${raw.absolute_url}` : `${COURTLISTENER_DEFAULT_BASE}/?q=${encodeURIComponent(name)}`,
      citations: (raw.citations ?? []).map(citationString).filter((s): s is string => !!s),
      opinionIds: (raw.sub_opinions ?? []).map(idFromRef).filter((n): n is number => n != null),
      docketId: raw.docket_id ?? idFromRef(raw.docket),
      precedentialStatus: raw.precedential_status ?? null,
    };
  }

  /**
   * Find and resolve the case citations in `text`. Long text is sent in pieces of at most 64,000 characters
   * (split on whitespace) and the offsets are mapped back onto `text`.
   */
  async citationLookup(text: string): Promise<ClCitationMatch[]> {
    const out: ClCitationMatch[] = [];
    let offset = 0;
    while (offset < text.length) {
      let end = Math.min(text.length, offset + CITATION_LOOKUP_MAX_CHARS);
      if (end < text.length) {
        const ws = text.lastIndexOf(' ', end);
        if (ws > offset + CITATION_LOOKUP_MAX_CHARS / 2) end = ws;
      }
      const piece = text.slice(offset, end);
      const rows = await this.request<RawLookup[]>('/api/rest/v4/citation-lookup/', { method: 'POST', form: { text: piece } });
      for (const r of Array.isArray(rows) ? rows : []) {
        out.push({
          citation: String(r.citation ?? ''),
          normalized: (r.normalized_citations ?? []).map(String),
          start: offset + Number(r.start_index ?? 0),
          end: offset + Number(r.end_index ?? 0),
          status: Number(r.status ?? 0),
          error: String(r.error_message ?? ''),
          clusters: (r.clusters ?? []).map((c) => this.mapCluster(c)),
        });
      }
      offset = end;
    }
    return out;
  }

  /**
   * Opinions that cite `opinionId` (the citation graph), following cursor pages until `scanMax` edges.
   * Returned newest first by opinion id (newer opinions get higher ids; the graph endpoint carries no dates).
   */
  async citingOpinions(opinionId: number, opts: { scanMax?: number } = {}): Promise<{ edges: ClCitingEdge[]; total: number | null }> {
    const scanMax = Math.max(1, opts.scanMax ?? 100);
    const edges = new Map<number, ClCitingEdge>();
    let total: number | null = null;
    let next: string | null = `/api/rest/v4/opinions-cited/?cited_opinion=${encodeURIComponent(String(opinionId))}`;
    for (let page = 0; next && edges.size < scanMax && page < 20; page++) {
      const data: RawPage<RawEdge> = await this.request<RawPage<RawEdge>>(next);
      if (total == null && data.count != null && Number.isFinite(Number(data.count))) total = Number(data.count);
      for (const e of data.results ?? []) {
        const id = idFromRef(e.citing_opinion);
        if (id == null || id === opinionId) continue;
        const prev = edges.get(id);
        edges.set(id, { citingOpinionId: id, depth: Math.max(prev?.depth ?? 0, Number(e.depth ?? 1)) });
      }
      next = data.next ?? null;
    }
    const list = [...edges.values()].sort((a, b) => b.citingOpinionId - a.citingOpinionId).slice(0, scanMax);
    return { edges: list, total: total ?? (next ? null : list.length) };
  }

  async opinion(id: number): Promise<ClOpinion> {
    const raw = await this.request<RawOpinion>(`/api/rest/v4/opinions/${id}/`);
    const html = raw.html_with_citations || raw.html || raw.html_lawbox || raw.html_columbia || raw.xml_harvard || '';
    const text = raw.plain_text?.trim() ? raw.plain_text : html ? htmlToPlain(html) : '';
    return {
      id: Number(raw.id ?? id),
      clusterId: raw.cluster_id ?? idFromRef(raw.cluster),
      text,
      url: raw.absolute_url ? `${COURTLISTENER_DEFAULT_BASE}${raw.absolute_url}` : `${COURTLISTENER_DEFAULT_BASE}/opinion/${id}/`,
    };
  }

  async cluster(id: number): Promise<ClCluster> {
    return this.mapCluster(await this.request<RawCluster>(`/api/rest/v4/clusters/${id}/`));
  }

  /** The court of a docket (`court_id` such as "scotus", "ca9", "cal"), cached per client. */
  async docketCourt(docketId: number): Promise<{ courtId: string; court: string }> {
    const hit = this.courtCache.get(docketId);
    if (hit) return hit;
    const raw = await this.request<{ court_id?: string; court?: string | null; court_citation_string?: string }>(
      `/api/rest/v4/dockets/${docketId}/?fields=court_id,court,court_citation_string`,
    );
    const courtId = raw.court_id ?? (typeof raw.court === 'string' ? (/\/courts\/([^/]+)\/?$/.exec(raw.court)?.[1] ?? '') : '');
    const out = { courtId, court: raw.court_citation_string || courtId };
    this.courtCache.set(docketId, out);
    return out;
  }

  /** Cluster plus its court (one cluster and, when needed, one docket request). */
  async caseInfo(clusterId: number): Promise<ClCaseInfo> {
    const c = await this.cluster(clusterId);
    const court = c.docketId != null ? await this.docketCourt(c.docketId).catch(() => ({ courtId: '', court: '' })) : { courtId: '', court: '' };
    return { ...c, ...court };
  }
}

export function createCourtListenerClient(opts: CourtListenerClientOptions = {}): CourtListenerClient {
  return new CourtListenerClient(opts);
}
