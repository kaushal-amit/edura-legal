// Phase 8 — S (Q7): Assist skips public sources whose reachability check fails, and explains why.
import { getSource, sourceHealth } from '@edura/sources';
import type { KnowledgeSourceId } from '@edura/shared';

export interface UnreachableSource { id: KnowledgeSourceId; name: string; issue: string }

/** Sources (of those given) that are unreachable right now. Never throws; checks are cached for 10 minutes. */
export async function unreachableSources(ids: readonly string[]): Promise<UnreachableSource[]> {
  const out: UnreachableSource[] = [];
  await Promise.all(ids.map(async (id) => {
    try {
      const h = await sourceHealth(id as KnowledgeSourceId);
      if (!h.ok) out.push({ id: id as KnowledgeSourceId, name: getSource(id as KnowledgeSourceId).name, issue: h.message ?? 'The service is unavailable.' });
    } catch { /* treat as reachable */ }
  }));
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
