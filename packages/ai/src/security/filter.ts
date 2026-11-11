// Phase 5 — the DLP prompt filter registered with setPromptFilter (runs before every model call with a workspace).
import { createHash } from 'node:crypto';
import { dlpPolicies, eq, getDb } from '@edura/db';
import type { DlpDetector, DlpMode, DlpPolicyDTO, DlpScope, DlpTestResultDTO } from '@edura/shared';
import { DLP_DETECTOR_LABELS } from '@edura/shared';
import { PolicyBlockedError, type ChatRequest, type UsageContext } from '../llm/index.js';
import { securityAudit } from './common.js';
import { DlpTokenizer, mapSegments, redactText, scanText, type DlpPolicyLike } from './dlp.js';

export interface DlpPolicy extends DlpPolicyLike {
  mode: DlpMode;
  detectors: DlpDetector[];
  customPatterns: { name: string; pattern: string }[];
  allowList: string[];
  scope: DlpScope;
}

export const DEFAULT_DLP_SCOPE: DlpScope = { prompts: true, uploads: false, exports: false, sources: false };

const POLICY_TTL_MS = 30_000;
const policyCache = new Map<string, { at: number; policy: DlpPolicy | null }>();
export function invalidateDlpPolicy(workspaceId?: string): void {
  if (workspaceId) policyCache.delete(workspaceId); else policyCache.clear();
}

export function policyFromRow(row: typeof dlpPolicies.$inferSelect | undefined): DlpPolicy | null {
  if (!row) return null;
  return {
    mode: row.mode,
    detectors: (row.detectors ?? []) as DlpDetector[],
    customPatterns: ((row.customPatterns ?? []) as { name?: unknown; pattern?: unknown }[])
      .filter((p) => typeof p.name === 'string' && typeof p.pattern === 'string') as { name: string; pattern: string }[],
    allowList: row.allowList ?? [],
    scope: { ...DEFAULT_DLP_SCOPE, ...(row.scope ?? {}) } as DlpScope,
  };
}

export function policyDTO(row: typeof dlpPolicies.$inferSelect | undefined): DlpPolicyDTO {
  const p = policyFromRow(row);
  return {
    mode: p?.mode ?? 'off',
    detectors: p?.detectors ?? ['email', 'phone', 'card', 'iban', 'us_ssn', 'uk_ni', 'passport'],
    customPatterns: p?.customPatterns ?? [],
    scope: p?.scope ?? DEFAULT_DLP_SCOPE,
    allowList: p?.allowList ?? [],
    updatedAt: row?.updatedAt?.toISOString() ?? null,
  };
}

export async function loadDlpPolicy(workspaceId: string): Promise<DlpPolicy | null> {
  const hit = policyCache.get(workspaceId);
  if (hit && Date.now() - hit.at < POLICY_TTL_MS) return hit.policy;
  const [row] = await getDb().select().from(dlpPolicies).where(eq(dlpPolicies.workspaceId, workspaceId)).limit(1);
  const policy = policyFromRow(row);
  policyCache.set(workspaceId, { at: Date.now(), policy });
  return policy;
}

const active = (p: DlpPolicy | null): p is DlpPolicy =>
  !!p && p.mode !== 'off' && (p.detectors.length > 0 || p.customPatterns.length > 0);

/**
 * The text with the workspace policy's detections replaced by tokens ([CARD_1], …), or unchanged when no policy is
 * active. Used to keep a prompt the policy blocked out of stored history as well as away from the model.
 */
export async function redactWithWorkspacePolicy(workspaceId: string, text: string): Promise<string> {
  const policy = await loadDlpPolicy(workspaceId);
  return active(policy) ? redactText(text, policy).text : text;
}

// ───────────────────────── request rewriting ─────────────────────────

export interface DlpApplyResult {
  req: ChatRequest;
  /** Matches in user-authored text (prompts, instructions). */
  userCounts: Record<string, number>;
  /** Matches redacted in source passages (only counted when they are redacted). */
  sourceCounts: Record<string, number>;
}

function diff(before: Record<string, number>, after: Record<string, number>, into: Record<string, number>): void {
  for (const [k, v] of Object.entries(after)) {
    const d = v - (before[k] ?? 0);
    if (d > 0) into[k] = (into[k] ?? 0) + d;
  }
}

/**
 * User-authored text is redacted in `redact` mode (counted in warn/block). Delimited source passages and tool
 * results are only redacted in `block` mode or with the stricter `scope.sources` option — redacting them changes
 * what the model can quote, so exact-quote citations over redacted values no longer match the document.
 */
export function applyDlpToRequest(req: ChatRequest, policy: DlpPolicy): DlpApplyResult {
  const tk = new DlpTokenizer();
  const userCounts: Record<string, number> = {};
  const sourceCounts: Record<string, number> = {};
  const redactUser = policy.mode === 'redact';
  const redactSources = policy.mode === 'block' || (policy.mode === 'redact' && policy.scope.sources);

  const userFn = (s: string): string => {
    if (!s) return s;
    if (redactUser) {
      const before = { ...tk.counts };
      const out = redactText(s, policy, tk).text;
      diff(before, tk.counts, userCounts);
      return out;
    }
    for (const m of scanText(s, policy)) userCounts[m.detector] = (userCounts[m.detector] ?? 0) + 1;
    return s;
  };
  const sourceFn = (s: string): string => {
    if (!redactSources || !s) return s;
    const before = { ...tk.counts };
    const out = redactText(s, policy, tk).text;
    diff(before, tk.counts, sourceCounts);
    return out;
  };
  const text = (s: string) => mapSegments(s, userFn, sourceFn);

  let changed = false;
  const messages = req.messages.map((m) => {
    if (m.role !== 'user') return m;
    if (typeof m.content === 'string') {
      const c = text(m.content);
      if (c === m.content) return m;
      changed = true;
      return { ...m, content: c };
    }
    let blockChanged = false;
    const content = m.content.map((b) => {
      if (b.type === 'text') {
        const t = text(b.text);
        if (t === b.text) return b;
        blockChanged = true;
        return { ...b, text: t };
      }
      if (b.type === 'tool_result') {
        if (typeof b.content === 'string') {
          const t = sourceFn(b.content);
          if (t === b.content) return b;
          blockChanged = true;
          return { ...b, content: t };
        }
        if (Array.isArray(b.content)) {
          let inner = false;
          const c = b.content.map((x) => {
            if (x.type !== 'text') return x;
            const t = sourceFn(x.text);
            if (t === x.text) return x;
            inner = true;
            return { ...x, text: t };
          });
          if (!inner) return b;
          blockChanged = true;
          return { ...b, content: c };
        }
      }
      return b;
    });
    if (!blockChanged) return m;
    changed = true;
    return { ...m, content };
  });
  return { req: changed ? { ...req, messages } : req, userCounts, sourceCounts };
}

// ───────────────────────── the hook ─────────────────────────

const total = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);
const label = (d: string) => (DLP_DETECTOR_LABELS as Record<string, string>)[d]?.replace(/ \(.*\)$/, '').toLowerCase() ?? d.replace(/^custom:/, '');
export function describeCounts(c: Record<string, number>): string {
  return Object.entries(c).map(([d, n]) => `${n} × ${label(d)}`).join(', ');
}

/** Audit de-duplication: an agent loop resends the same prompt on every step. */
const recentAudits = new Map<string, number>();
const AUDIT_DEDUPE_MS = 10 * 60_000;
function seenRecently(key: string): boolean {
  const now = Date.now();
  if (recentAudits.size > 5000) for (const [k, t] of recentAudits) if (now - t > AUDIT_DEDUPE_MS) recentAudits.delete(k);
  const t = recentAudits.get(key);
  recentAudits.set(key, now);
  return t !== undefined && now - t < AUDIT_DEDUPE_MS;
}

function userTextFingerprint(req: ChatRequest): string {
  const h = createHash('sha256');
  for (const m of req.messages) if (m.role === 'user') h.update(typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  return h.digest('hex');
}

export async function dlpPromptFilter(req: ChatRequest, ctx: UsageContext): Promise<ChatRequest> {
  if (!ctx.workspaceId) return req;
  const policy = await loadDlpPolicy(ctx.workspaceId);
  if (!active(policy) || !policy.scope.prompts) return req;
  const res = applyDlpToRequest(req, policy);
  const userTotal = total(res.userCounts);
  const sourceTotal = total(res.sourceCounts);
  if (!userTotal && !sourceTotal) return req;

  const outcome = policy.mode === 'block' && userTotal > 0 ? 'blocked' : policy.mode === 'warn' ? 'warned' : 'redacted';
  const key = `${ctx.workspaceId}:${ctx.userId ?? ''}:${outcome}:${userTextFingerprint(req)}`;
  if (!seenRecently(key)) {
    await securityAudit(ctx.workspaceId, ctx.userId ?? null, 'security.dlp_hit', null, {
      mode: policy.mode, outcome, feature: ctx.feature, task: req.task, scope: 'prompt',
      counts: res.userCounts, sourceCounts: res.sourceCounts, total: userTotal + sourceTotal,
    });
  }
  if (outcome === 'blocked') {
    throw new PolicyBlockedError(
      `Blocked by your workspace's data-loss policy: the message contains ${describeCounts(res.userCounts)}. Remove the sensitive data and try again.`,
      { detectors: res.userCounts },
    );
  }
  return res.req;
}

/** Settings preview: what a prompt would become under the given policy. */
export function previewDlp(text: string, policy: DlpPolicy): DlpTestResultDTO {
  const { text: redacted, tokenizer } = redactText(text, policy);
  const counts = { ...tokenizer.counts };
  const n = total(counts);
  const outcome: DlpTestResultDTO['outcome'] = n === 0 || policy.mode === 'off' ? 'allow' : policy.mode === 'warn' ? 'warn' : policy.mode === 'block' ? 'block' : 'redact';
  return { output: outcome === 'redact' ? redacted : outcome === 'block' ? '' : text, redacted, counts, total: n, outcome };
}

const TEXT_EXTS = new Set(['txt', 'md', 'csv', 'json', 'xml', 'html', 'htm', 'eml']);

/**
 * Optional upload scope: scans text-based uploads. Block mode refuses the upload (PolicyBlockedError); other
 * modes only record a DLP event (an uploaded file cannot be redacted in place). Returns the counts.
 */
export async function dlpCheckUpload(workspaceId: string, userId: string | null, name: string, buffer: Buffer): Promise<Record<string, number>> {
  const policy = await loadDlpPolicy(workspaceId);
  if (!active(policy) || !policy.scope.uploads) return {};
  const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? '').toLowerCase();
  if (!TEXT_EXTS.has(ext)) return {};
  const counts: Record<string, number> = {};
  for (const m of scanText(buffer.subarray(0, 2_000_000).toString('utf8'), policy)) counts[m.detector] = (counts[m.detector] ?? 0) + 1;
  if (!total(counts)) return counts;
  const blocked = policy.mode === 'block';
  await securityAudit(workspaceId, userId, 'security.dlp_hit', null, { mode: policy.mode, outcome: blocked ? 'blocked' : 'warned', scope: 'upload', ext, counts, total: total(counts) });
  if (blocked) throw new PolicyBlockedError(`Upload blocked by your workspace's data-loss policy: ${name} contains ${describeCounts(counts)}.`, { detectors: counts });
  return counts;
}

/** Optional export scope: redacts (redact/block) or records (warn) sensitive data in exported text. */
export async function dlpFilterExport(workspaceId: string, userId: string | null, text: string, what = 'export'): Promise<string> {
  const policy = await loadDlpPolicy(workspaceId);
  if (!active(policy) || !policy.scope.exports) return text;
  const { text: redacted, tokenizer } = redactText(text, policy);
  if (!tokenizer.total) return text;
  await securityAudit(workspaceId, userId, 'security.dlp_hit', null, {
    mode: policy.mode, outcome: policy.mode === 'warn' ? 'warned' : 'redacted', scope: 'export', what, counts: tokenizer.counts, total: tokenizer.total,
  });
  return policy.mode === 'warn' ? text : redacted;
}
