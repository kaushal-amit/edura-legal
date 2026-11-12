// Phase 8 — G: per-turn Assist additions — review tables in scope (search_grid), the agentic DMS search tool and the
// web domain preferences. runAssistTurn calls this once and merges the result (keeps edits to index.ts small).
import type { KnowledgeSourceId, SourceFilterValues } from '@edura/shared';
import type { CitationRegistry } from '../citations.js';
import { featureEnabled } from '../features.js';
import type { LoopTool } from '../assist/loop.js';
import { gridScopeBlock, loadGridScope, makeGridAssistTools } from '../assist/grid-tools.js';
import { makeDmsAssistTools, ownDmsConnection } from '../assist/dms-tools.js';
import { hasDomainPrefs, loadWorkspaceDomainPrefs, mergeDomainPrefs, type DomainPrefs } from './domains.js';

export interface AssistTurnExtras {
  tools: LoopTool[];
  /** Extra system-prompt lines (appended to the dynamic system text). */
  system: string;
  domainPrefs?: DomainPrefs;
  /** Steps shown in the "Work" disclosure. */
  steps: { tool: string; label: string }[];
}

export async function assistTurnExtras(a: {
  workspaceId: string; userId: string; threadId: string; gridIds: string[]; sources: KnowledgeSourceId[]; registry: CitationRegistry;
  filters?: Map<KnowledgeSourceId, { name: string; filters: SourceFilterValues }>;
  /** Off for channel / API turns that have no thread UI to review DMS results in. */
  dms?: boolean;
}): Promise<AssistTurnExtras> {
  const tools: LoopTool[] = [];
  const system: string[] = [];
  const steps: AssistTurnExtras['steps'] = [];

  const grids = await loadGridScope(a.workspaceId, [...new Set(a.gridIds)]);
  if (grids.length) {
    tools.push(...makeGridAssistTools({ workspaceId: a.workspaceId, grids, registry: a.registry }));
    system.push(gridScopeBlock(grids), 'Answers about the review tables must come from search_grid results and cite the markers it returns (they point to the passages behind each cell). Review tables count as documents in scope.');
  }

  if (a.dms !== false && await featureEnabled(a.workspaceId, a.userId, 'dms_agent').catch(() => false)) {
    const conn = await ownDmsConnection(a.workspaceId, a.userId).catch(() => null);
    if (conn) {
      tools.push(...makeDmsAssistTools({ workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId, provider: conn.provider }));
      system.push(`The user has connected ${conn.provider === 'google_drive' ? 'Google Drive' : 'SharePoint / OneDrive'}; when they ask to find or bring in documents from it, use search_dms.`);
    }
  }

  let domainPrefs: DomainPrefs | undefined;
  if (a.sources.includes('web')) {
    const w = await loadWorkspaceDomainPrefs(a.workspaceId).catch(() => null);
    const merged = mergeDomainPrefs(w, a.filters?.get('web')?.filters);
    if (hasDomainPrefs(merged)) {
      domainPrefs = merged;
      steps.push({ tool: 'domain_prefs', label: `Web domain preferences applied (${merged.preferred.length} preferred, ${merged.blocked.length} blocked)` });
    }
  }
  return { tools, system: system.join('\n'), domainPrefs, steps };
}
