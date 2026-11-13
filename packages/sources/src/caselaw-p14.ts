/**
 * Phase 14 — P3: case-law connection per workspace and judgment text for proposition checks.
 *
 * - A workspace can store its own CourtListener token. Code that serves a workspace runs inside
 *   `withCaseLawScope({ courtListenerToken })`; `courtListenerToken()` returns the scoped token there and the
 *   server-wide environment token otherwise (the instance fallback).
 * - `testCourtListenerToken` makes one cheap authenticated request to tell a working token from a rejected one.
 * - `fetchFindCaseLawJudgment` (UK neutral citations, The National Archives' Find Case Law, open data) and
 *   `fetchEurLexJudgment` (CJEU / General Court judgments on EUR-Lex) return judgment text for proposition
 *   checks. Every fetch is injectable and never throws: no text means "could not verify".
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { htmlToPlain } from './http.js';

// ───────────────────────── Workspace scope ─────────────────────────

export interface CaseLawScope {
  /** The effective CourtListener token for the workspace ('' = not connected). */
  courtListenerToken: string;
}
const scope = new AsyncLocalStorage<CaseLawScope>();

/** Run `fn` with a workspace's case-law connection (async continuations inherit it). */
export function withCaseLawScope<T>(s: CaseLawScope, fn: () => T): T {
  return scope.run(s, fn);
}

/** The scoped token, or undefined outside a workspace scope. */
export function scopedCourtListenerToken(): string | undefined {
  return scope.getStore()?.courtListenerToken;
}

// ───────────────────────── Token test ─────────────────────────

export type CaseLawTestCode = 'ok' | 'unauthorized' | 'unreachable' | 'rate_limited' | 'not_configured' | 'error';
export interface CaseLawTestOutcome { ok: boolean; code: CaseLawTestCode; message: string }

/** One authenticated request (the courts list, a few bytes) that succeeds only with a valid token. */
export async function testCourtListenerToken(token: string, opts: { baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<CaseLawTestOutcome> {
  const t = token.trim();
  if (!t) return { ok: false, code: 'not_configured', message: 'No token to test.' };
  const base = (opts.baseUrl ?? (process.env.COURTLISTENER_BASE_URL?.trim() || 'https://www.courtlistener.com')).replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${base}/api/rest/v4/courts/?id=scotus&fields=id`, {
      headers: { Accept: 'application/json', Authorization: `Token ${t}` }, signal: ctrl.signal,
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { ok: true, code: 'ok', message: 'Connected to CourtListener.' };
    if (res.status === 401 || res.status === 403) return { ok: false, code: 'unauthorized', message: 'CourtListener rejected this token. Check that it was copied in full.' };
    if (res.status === 429) return { ok: false, code: 'rate_limited', message: 'CourtListener is rate limiting requests. Try again in a minute.' };
    return { ok: false, code: 'error', message: `CourtListener answered HTTP ${res.status}.` };
  } catch (err) {
    return { ok: false, code: 'unreachable', message: ctrl.signal.aborted ? 'CourtListener did not answer within 10 seconds.' : `Could not reach CourtListener (${err instanceof Error ? err.message : String(err)}).` };
  } finally {
    clearTimeout(timer);
  }
}

// ───────────────────────── Judgment text (UK, EU) ─────────────────────────

export interface JudgmentText { title: string; url: string; text: string }
export interface JudgmentFetchOptions { baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number }

async function fetchText(url: string, opts: JudgmentFetchOptions, accept: string): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15_000);
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, { headers: { Accept: accept, 'User-Agent': 'EduraLegal/0.6 (legal research)' }, signal: ctrl.signal });
    // A 202 with an empty body is a bot challenge (EUR-Lex, legislation.gov.uk): treat as unavailable.
    if (!res.ok || res.status === 202) { await res.body?.cancel().catch(() => undefined); return null; }
    const body = await res.text();
    return body.length > 8_000_000 ? body.slice(0, 8_000_000) : body;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Find Case Law path of a UK neutral citation: "[2023] UKSC 12" → "uksc/2023/12", "[2018] EWHC 123 (Ch)" → "ewhc/ch/2018/123". */
export function findCaseLawPath(neutral: string): string | null {
  const m = /^\[(\d{4})\]\s+(UKSC|UKPC|UKHL|EWCA|EWHC|UKUT|UKFTT|EWCOP|EWFC|UKEAT)\s+(?:(Civ|Crim)\s+)?(\d{1,5})(?:\s+\(([A-Za-z]+)\))?$/.exec(neutral.trim());
  if (!m) return null;
  const [, year, court, division, num, sub] = m;
  const c = court!.toLowerCase();
  if (c === 'ewca') return division ? `ewca/${division.toLowerCase()}/${year}/${num}` : null;
  if (c === 'ewhc' || c === 'ukut' || c === 'ukftt') return sub ? `${c}/${sub.toLowerCase()}/${year}/${num}` : null;
  return `${c}/${year}/${num}`;
}

export function findCaseLawBaseUrl(): string {
  return (process.env.FIND_CASE_LAW_BASE_URL?.trim() || 'https://caselaw.nationalarchives.gov.uk').replace(/\/+$/, '');
}

/** Text of a UK judgment by neutral citation (2001 onwards; older judgments are mostly not published there). */
export async function fetchFindCaseLawJudgment(neutral: string, opts: JudgmentFetchOptions = {}): Promise<JudgmentText | null> {
  const path = findCaseLawPath(neutral);
  if (!path) return null;
  const base = (opts.baseUrl ?? findCaseLawBaseUrl()).replace(/\/+$/, '');
  const xml = await fetchText(`${base}/${path}/data.xml`, opts, 'application/xml, text/xml');
  if (!xml) return null;
  const title = /<FRBRname\s+value="([^"]+)"/.exec(xml)?.[1] ?? neutral;
  const text = htmlToPlain(xml.replace(/<meta>[\s\S]*?<\/meta>/i, ''));
  return text.length > 200 ? { title: decodeEntities(title), url: `https://caselaw.nationalarchives.gov.uk/${path}`, text } : null;
}

/** CELEX number of a CJEU / General Court judgment: "C-131/12" → "62012CJ0131", "T-201/04" → "62004TJ0201", "26/62" → "61962CJ0026". */
export function celexForCase(caseNumber: string): string | null {
  const m = /^(?:([CT])-)?(\d{1,4})\/(\d{2})$/.exec(caseNumber.trim());
  if (!m) return null;
  const yy = Number(m[3]);
  // Case years: 1953-1999 written 53-99, 2000 onwards 00-52.
  const year = yy >= 53 ? 1900 + yy : 2000 + yy;
  return `6${year}${m[1] === 'T' ? 'TJ' : 'CJ'}${m[2]!.padStart(4, '0')}`;
}

export function eurlexBaseUrl(): string {
  return (process.env.EURLEX_BASE_URL?.trim() || 'https://eur-lex.europa.eu').replace(/\/+$/, '');
}

/** Text of an EU judgment from EUR-Lex (English), by CELEX number or ECLI. */
export async function fetchEurLexJudgment(ref: { celex?: string | null; ecli?: string | null }, opts: JudgmentFetchOptions = {}): Promise<JudgmentText | null> {
  const base = (opts.baseUrl ?? eurlexBaseUrl()).replace(/\/+$/, '');
  const uri = ref.celex ? `CELEX:${ref.celex}` : ref.ecli ? `ecli:${ref.ecli}` : null;
  if (!uri) return null;
  const html = await fetchText(`${base}/legal-content/EN/TXT/HTML/?uri=${encodeURIComponent(uri)}`, opts, 'text/html');
  if (!html) return null;
  const title = /<title>([^<]+)<\/title>/i.exec(html)?.[1]?.trim() ?? (ref.celex ?? ref.ecli ?? '');
  const text = htmlToPlain(html);
  return text.length > 200 ? { title: decodeEntities(title), url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=${encodeURIComponent(uri)}`, text } : null;
}

const decodeEntities = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
