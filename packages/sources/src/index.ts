import type { KnowledgeSourceId } from '@edura/shared';
import { courtlistener } from './courtlistener.js';
import { ecfr } from './ecfr.js';
import { edgar } from './edgar.js';
import { eurlex } from './eurlex.js';
import { ukLegislation } from './ukLegislation.js';
import { web } from './web.js';
import type { KnowledgeSource } from './types.js';

export type { KnowledgeSource, SourceResult, SearchOptions } from './types.js';
export * from './courtlistener-client.js';
export { edgar, eurlex, courtlistener, ecfr, ukLegislation, web };

const REGISTRY: Record<KnowledgeSourceId, KnowledgeSource> = {
  edgar,
  eurlex,
  courtlistener,
  ecfr,
  uk_legislation: ukLegislation,
  web,
};

export function listSources(): KnowledgeSource[] {
  return Object.values(REGISTRY);
}

export function getSource(id: KnowledgeSourceId): KnowledgeSource {
  const s = REGISTRY[id];
  if (!s) throw new Error(`Unknown knowledge source: ${id}`);
  return s;
}
