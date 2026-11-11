import type { KnowledgeSourceId, SourceFilterValues } from '@edura/shared';

export interface SourceResult {
  title: string;
  url: string;
  text: string;
  citation?: string;
  date?: string;
  metadata?: Record<string, unknown>;
}

export interface SearchOptions {
  limit?: number;
  /** Phase 7: saved source filter (court, date range, form types, domains). Use `searchWithFilters` to apply it. */
  filters?: SourceFilterValues;
}

export interface KnowledgeSource {
  id: KnowledgeSourceId;
  name: string;
  description: string;
  jurisdiction: string;
  configured(): boolean;
  search(query: string, opts?: SearchOptions): Promise<SourceResult[]>;
}
