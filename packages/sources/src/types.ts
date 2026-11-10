import type { KnowledgeSourceId } from '@edura/shared';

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
}

export interface KnowledgeSource {
  id: KnowledgeSourceId;
  name: string;
  description: string;
  jurisdiction: string;
  configured(): boolean;
  search(query: string, opts?: SearchOptions): Promise<SourceResult[]>;
}
