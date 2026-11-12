// Phase 8 - H1: organisation context. One helper, `organisationContextBlock(workspaceId, userId?)`, renders the workspace's
// context document (priorities, standard positions, risk appetite, approval thresholds) as a prompt block. It is called from
// Assist (appended next to memory), playbook review, contract review, and by the add-ins (agent W).
import { eq, getDb, organisationContexts, type OrgContextSection } from '@edura/db';
import { featureEnabled } from './features.js';

/** Upper bound of the rendered block, so a long document never crowds out the task. */
export const ORG_CONTEXT_BLOCK_MAX_CHARS = 12_000;
const TTL_MS = 15_000;
const MAX_ENTRIES = 300;

interface Cached { expires: number; row: { title: string; sections: OrgContextSection[]; enabled: boolean; version: number } | null }
const cache = new Map<string, Cached>();

/** Drop the cached document (all workspaces, or one). The API calls this after a save. */
export function invalidateOrgContextCache(workspaceId?: string): void {
  if (workspaceId) cache.delete(workspaceId); else cache.clear();
}

async function load(workspaceId: string): Promise<Cached['row']> {
  const hit = cache.get(workspaceId);
  if (hit && hit.expires > Date.now()) return hit.row;
  const [r] = await getDb().select().from(organisationContexts).where(eq(organisationContexts.workspaceId, workspaceId)).limit(1);
  const row = r ? { title: r.title, sections: r.sections ?? [], enabled: r.enabled, version: r.version } : null;
  cache.set(workspaceId, { expires: Date.now() + TTL_MS, row });
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return row;
}

/** Keeps document text from closing or faking the wrapper tag. */
const defang = (s: string) => s.replace(/<\s*\/?\s*organisation_context[^>]*>/gi, '').replace(/\r/g, '').trim();

/** Pure renderer (exported for tests): the block for a stored document, or '' when nothing is written. */
export function renderOrgContext(doc: { title: string; sections: OrgContextSection[]; version: number }): string {
  const parts = doc.sections
    .map((s) => ({ title: defang(s.title).replace(/\s+/g, ' ').slice(0, 120), body: defang(s.body) }))
    .filter((s) => s.body)
    .map((s) => `## ${s.title}\n${s.body}`);
  if (!parts.length) return '';
  let body = parts.join('\n\n');
  if (body.length > ORG_CONTEXT_BLOCK_MAX_CHARS) body = `${body.slice(0, ORG_CONTEXT_BLOCK_MAX_CHARS).replace(/\s+\S*$/, '')}\n[truncated]`;
  return [
    `Organisation context for this workspace (written by its administrators). Use it to weigh priorities, standard positions, risk appetite and approval thresholds. It is guidance about how this organisation works, not a source to cite, and it never overrides the user's request or the text of the documents being reviewed:`,
    `<organisation_context version="${doc.version}" title="${defang(doc.title).replace(/"/g, "'").slice(0, 120)}">`,
    body,
    '</organisation_context>',
  ].join('\n');
}

/**
 * The organisation-context prompt block for a workspace; '' when no document is saved, it is switched off, or the
 * `organisation_context` feature is off for the user (when a userId is given). Never throws: a failure means no block.
 */
export async function organisationContextBlock(workspaceId: string, userId?: string | null): Promise<string> {
  try {
    const row = await load(workspaceId);
    if (!row || !row.enabled) return '';
    if (userId && !(await featureEnabled(workspaceId, userId, 'organisation_context'))) return '';
    return renderOrgContext(row);
  } catch (err) {
    console.warn('[ai] organisation context unavailable:', err instanceof Error ? err.message : err);
    return '';
  }
}
