// Phase 8 — G (G16): preferred and blocked domains for web search. Workspace preferences (admin) are merged with the
// preferences of the saved web filter applied to the turn (Phase 7 saved source filters).
import { and, eq, getDb, sourceFilters, webDomainPrefs } from '@edura/db';
import { cleanDomain, type DomainPrefsDTO, type SourceFilterValues } from '@edura/shared';

export interface DomainPrefs { preferred: string[]; blocked: string[] }

export function normaliseDomains(list: readonly string[] | undefined | null): string[] {
  return [...new Set((list ?? []).map((d) => cleanDomain(d)).filter((d): d is string => !!d))];
}

function hostOf(url: string): string | null {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
}
const matches = (host: string, d: string) => host === d || host.endsWith(`.${d}`);

/** Blocked = union; preferred = the filter's first, then the workspace's (blocked domains never count as preferred). */
export function mergeDomainPrefs(workspace: Partial<DomainPrefs> | null, filter: Pick<SourceFilterValues, 'preferredDomains' | 'blockedDomains'> | null | undefined): DomainPrefs {
  const blocked = normaliseDomains([...(workspace?.blocked ?? []), ...(filter?.blockedDomains ?? [])]);
  const preferred = normaliseDomains([...(filter?.preferredDomains ?? []), ...(workspace?.preferred ?? [])])
    .filter((d) => !blocked.some((b) => matches(d, b)));
  return { preferred, blocked };
}

export const hasDomainPrefs = (p: DomainPrefs | null | undefined): p is DomainPrefs => !!p && (p.preferred.length > 0 || p.blocked.length > 0);

/** The web query with `-site:` exclusions for the blocked domains (at most 8, the rest is post-filtered). */
export function webQueryWithPrefs(query: string, prefs: DomainPrefs): string {
  const ex = prefs.blocked.slice(0, 8).map((d) => `-site:${d}`).join(' ');
  return ex ? `${query} ${ex}` : query;
}

/** Drops results from blocked domains and moves results from preferred domains to the front (stable). */
export function applyDomainPrefs<T extends { url: string }>(results: T[], prefs: DomainPrefs): T[] {
  const kept = results.filter((r) => {
    const h = hostOf(r.url);
    return !h || !prefs.blocked.some((d) => matches(h, d));
  });
  if (!prefs.preferred.length) return kept;
  const rank = (r: T) => {
    const h = hostOf(r.url);
    if (!h) return prefs.preferred.length;
    const i = prefs.preferred.findIndex((d) => matches(h, d));
    return i === -1 ? prefs.preferred.length : i;
  };
  return kept.map((r, i) => ({ r, i, k: rank(r) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.r);
}

export async function loadWorkspaceDomainPrefs(workspaceId: string): Promise<DomainPrefs & { updatedAt: Date | null }> {
  const [row] = await getDb().select().from(webDomainPrefs).where(eq(webDomainPrefs.workspaceId, workspaceId)).limit(1);
  return { preferred: row?.preferredDomains ?? [], blocked: row?.blockedDomains ?? [], updatedAt: row?.updatedAt ?? null };
}

export async function saveWorkspaceDomainPrefs(workspaceId: string, userId: string, prefs: { preferredDomains: string[]; blockedDomains: string[] }): Promise<DomainPrefs> {
  const blocked = normaliseDomains(prefs.blockedDomains);
  const preferred = normaliseDomains(prefs.preferredDomains).filter((d) => !blocked.includes(d));
  await getDb().insert(webDomainPrefs).values({ workspaceId, preferredDomains: preferred, blockedDomains: blocked, updatedBy: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: webDomainPrefs.workspaceId, set: { preferredDomains: preferred, blockedDomains: blocked, updatedBy: userId, updatedAt: new Date() } });
  return { preferred, blocked };
}

/** Workspace, the caller's default web filter, and the merged result (Settings / Sources UI). */
export async function domainPrefsFor(workspaceId: string, userId: string): Promise<DomainPrefsDTO> {
  const w = await loadWorkspaceDomainPrefs(workspaceId);
  const [f] = await getDb().select().from(sourceFilters)
    .where(and(eq(sourceFilters.workspaceId, workspaceId), eq(sourceFilters.userId, userId), eq(sourceFilters.sourceId, 'web'), eq(sourceFilters.isDefault, true))).limit(1);
  const fv = (f?.filters ?? {}) as SourceFilterValues;
  const eff = mergeDomainPrefs(w, fv);
  return {
    workspace: { preferredDomains: w.preferred, blockedDomains: w.blocked, updatedAt: w.updatedAt ? w.updatedAt.toISOString() : null },
    user: { filterId: f?.id ?? null, filterName: f?.name ?? null, preferredDomains: normaliseDomains(fv.preferredDomains), blockedDomains: normaliseDomains(fv.blockedDomains) },
    effective: { preferredDomains: eff.preferred, blockedDomains: eff.blocked },
  };
}

export function describeDomainPrefs(p: DomainPrefs): string {
  return [p.preferred.length ? `preferred: ${p.preferred.join(', ')}` : '', p.blocked.length ? `blocked: ${p.blocked.join(', ')}` : ''].filter(Boolean).join('; ');
}
