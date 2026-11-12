import { and, eq, files, getDb, inArray, or, sourceSnippets, isNull } from '@edura/db';
import { getFileChunks, hybridSearch, type RetrievedChunk } from '@edura/retrieval';
import type { KnowledgeSourceId, QueryContext, SourceFilterValues, WorkspaceSettings } from '@edura/shared';
import { describeFilters, getSource, searchWithFilters, type SourceResult } from '@edura/sources';
import { formatCitable, type CitationRegistry } from '../citations.js';
import type { LoopTool } from './loop.js';
import { applyDomainPrefs, describeDomainPrefs, hasDomainPrefs, webQueryWithPrefs, type DomainPrefs } from '../assist-p8/domains.js'; // Phase 8 — G

export interface DocScope {
  workspaceId: string;
  projectIds: string[];
  /** Explicit file ids: context.fileIds plus thread loose files. */
  fileIds: string[];
}

/** Sources usable in this turn: requested in context AND enabled in workspace settings AND configured. */
export function allowedSources(context: Pick<QueryContext, 'sources'>, settings: WorkspaceSettings): KnowledgeSourceId[] {
  return (context.sources ?? []).filter((s) => settings.enabledSources.includes(s) && getSource(s).configured());
}

export function hasDocScope(scope: DocScope): boolean {
  return scope.projectIds.length > 0 || scope.fileIds.length > 0;
}

/** A scope of at most this many documents is searched with per-document coverage (see selectCoverage). */
export const COVERAGE_MAX_FILES = 20;

/**
 * Pick up to `limit` passages so that every document with a hit is represented: the best passage of each document
 * first (in rank order), then the best remaining passages. A plain top-k can fill up with one or two documents and
 * miss the rest, which breaks "compare / which is shortest / list all" questions over a small project.
 */
export function selectCoverage<T extends { fileId: string }>(ranked: T[], limit: number): T[] {
  const seen = new Set<string>();
  const first: T[] = [];
  const rest: T[] = [];
  for (const c of ranked) {
    if (seen.has(c.fileId)) rest.push(c); else { seen.add(c.fileId); first.push(c); }
  }
  return [...first, ...rest].slice(0, Math.max(limit, 1));
}

/** Ready, non-deleted documents in the (possibly narrowed) scope, counted up to COVERAGE_MAX_FILES + 1. */
async function scopeFileCount(scope: DocScope, narrowed?: string[]): Promise<number> {
  const conds = narrowed ? [inArray(files.id, narrowed)] : [
    ...(scope.projectIds.length ? [inArray(files.projectId, scope.projectIds)] : []),
    ...(scope.fileIds.length ? [inArray(files.id, scope.fileIds)] : []),
  ];
  if (!conds.length) return 0;
  const rows = await getDb().select({ id: files.id }).from(files)
    .where(and(eq(files.workspaceId, scope.workspaceId), eq(files.status, 'ready'), isNull(files.deletedAt), conds.length === 1 ? conds[0] : or(...conds)))
    .limit(COVERAGE_MAX_FILES + 1);
  return rows.length;
}

/** Search the scoped documents and register the hits as citable items. */
export async function searchDocuments(scope: DocScope, registry: CitationRegistry, query: string, opts: { fileIds?: string[]; k?: number } = {}) {
  const narrowed = opts.fileIds?.length ? opts.fileIds : undefined;
  const search = (k: number) => hybridSearch({
    workspaceId: scope.workspaceId,
    query,
    projectIds: narrowed ? [] : scope.projectIds,
    fileIds: narrowed ?? scope.fileIds,
    k,
  });
  let chunks: RetrievedChunk[];
  const nFiles = opts.k ? 0 : await scopeFileCount(scope, narrowed).catch(() => 0);
  if (nFiles > 1 && nFiles <= COVERAGE_MAX_FILES) {
    // Small scope: look wider, then make sure every document that matched is represented.
    chunks = selectCoverage(await search(Math.min(nFiles * 3, 60)), Math.max(8, nFiles + 4));
  } else {
    chunks = await search(opts.k ?? 8);
  }
  return chunks.map((c) => registry.addChunk(c));
}

/** Persist source results to source_snippets (so citations stay resolvable) and register them. */
export async function searchKnowledgeSource(
  workspaceId: string, registry: CitationRegistry, sourceId: KnowledgeSourceId, query: string, limit = 5, filters?: SourceFilterValues,
  domainPrefs?: DomainPrefs, // Phase 8 — G: preferred / blocked web domains
) {
  // Phase 7 (A3): a saved source filter narrows the search (native parameters + post-filter).
  const prefs = sourceId === 'web' && hasDomainPrefs(domainPrefs) ? domainPrefs : null;
  const results: SourceResult[] = prefs
    ? applyDomainPrefs(await searchWithFilters(getSource(sourceId), webQueryWithPrefs(query, prefs), filters, { limit: Math.min(limit * 2, 10) }), prefs).slice(0, limit)
    : await searchWithFilters(getSource(sourceId), query, filters, { limit });
  if (!results.length) return [];
  const rows = await getDb().insert(sourceSnippets).values(results.map((r) => ({
    workspaceId,
    sourceId,
    title: r.title.slice(0, 500),
    url: r.url,
    text: r.text,
    metadata: { ...(r.metadata ?? {}), citation: r.citation ?? null, date: r.date ?? null, query, ...(filters ? { filters } : {}) },
  }))).returning({ id: sourceSnippets.id });
  return results.map((r, i) => registry.addSnippet({ snippetId: rows[i]!.id, sourceId, title: r.title, url: r.url, text: r.text, citation: r.citation }));
}

/** Is this file inside the scope (workspace + project/file/thread)? */
export async function fileInScope(scope: DocScope, fileId: string): Promise<{ id: string; name: string } | null> {
  const conds = [];
  if (scope.projectIds.length) conds.push(inArray(files.projectId, scope.projectIds));
  if (scope.fileIds.length) conds.push(inArray(files.id, scope.fileIds));
  if (!conds.length) return null;
  const [row] = await getDb().select({ id: files.id, name: files.name }).from(files)
    .where(and(eq(files.id, fileId), eq(files.workspaceId, scope.workspaceId), isNull(files.deletedAt), conds.length === 1 ? conds[0] : or(...conds)));
  return row ?? null;
}

export function makeAssistTools(a: {
  scope: DocScope;
  sources: KnowledgeSourceId[];
  registry: CitationRegistry;
  /** Phase 7 (A3): saved filter applied per source this turn. */
  filters?: Map<KnowledgeSourceId, { name: string; filters: SourceFilterValues }>;
  /** Phase 8 — G: preferred / blocked web domains (workspace + applied web filter). */
  domainPrefs?: DomainPrefs;
}): LoopTool[] {
  const tools: LoopTool[] = [];
  const { scope, registry } = a;

  if (hasDocScope(scope)) {
    tools.push({
      def: {
        name: 'search_documents',
        description: 'Hybrid (semantic + keyword) search over the documents in scope: the selected Vault projects, selected files and files attached to this thread. Returns the most relevant passages as citable <source> blocks. Write specific queries (clause names, defined terms, parties).',
        input_schema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'What to look for.' },
            fileIds: { type: 'array', items: { type: 'string' }, description: 'Optional: restrict to these file ids (must be in scope).' },
          },
          required: ['query'],
        },
      },
      label: (i) => `Searching documents for "${String(i.query ?? '').slice(0, 80)}"`,
      async run(input) {
        const query = String(input.query ?? '').trim();
        if (!query) return { content: 'Empty query.', summary: 'Empty query', isError: true };
        let fileIds = Array.isArray(input.fileIds) ? input.fileIds.map(String) : undefined;
        if (fileIds?.length) {
          const ok = await Promise.all(fileIds.map((f) => fileInScope(scope, f)));
          fileIds = fileIds.filter((_, i) => ok[i]);
          if (!fileIds.length) return { content: 'None of the requested files are in scope.', summary: 'Files not in scope', isError: true };
        }
        const items = await searchDocuments(scope, registry, query, { fileIds });
        if (!items.length) return { content: 'No matching passages found.', summary: 'No results', count: 0 };
        const docs = new Set(items.map((i) => (i.target.kind === 'file' ? i.target.fileId : '')));
        return {
          content: items.map((i) => formatCitable(i)).join('\n\n'),
          summary: `${items.length} passage${items.length === 1 ? '' : 's'} from ${docs.size} document${docs.size === 1 ? '' : 's'}`,
          count: items.length,
        };
      },
    });

    tools.push({
      def: {
        name: 'read_file',
        description: 'Read a document in scope from the beginning (in order), as citable passages. Use when you need the whole context of a document rather than search hits. Large documents are truncated; use search_documents for later sections.',
        input_schema: {
          type: 'object',
          properties: { fileId: { type: 'string' }, maxPassages: { type: 'number', description: 'Default 25, max 40.' } },
          required: ['fileId'],
        },
      },
      label: (i) => `Reading ${String(i.fileId ?? 'file')}`,
      async run(input) {
        const fileId = String(input.fileId ?? '');
        const file = await fileInScope(scope, fileId);
        if (!file) return { content: 'That file is not available in this conversation.', summary: 'File not in scope', isError: true };
        const max = Math.min(Math.max(Number(input.maxPassages) || 25, 1), 40);
        const chunks = await getFileChunks(fileId, { limit: max });
        if (!chunks.length) return { content: `${file.name} has no extracted text (it may still be processing).`, summary: 'No text', count: 0 };
        const items = chunks.map((c) => registry.addChunk(c));
        return {
          content: `Document: ${file.name}\n\n` + items.map((i) => formatCitable(i, 4000)).join('\n\n'),
          summary: `Read ${items.length} passages of ${file.name}`,
          count: items.length,
        };
      },
    });
  }

  if (a.sources.length) {
    tools.push({
      def: {
        name: 'search_source',
        description: `Search a public legal knowledge source. Available: ${a.sources.map((s) => `${s} (${getSource(s).name}: ${getSource(s).description})`).join('; ')}. Use short keyword queries (statute names, legal concepts, party names) rather than full sentences.${a.filters?.size ? ` Saved filters are applied automatically: ${[...a.filters].map(([s, f]) => `${s} — "${f.name}" (${describeFilters(f.filters)})`).join('; ')}.` : ''}${a.sources.includes('web') && hasDomainPrefs(a.domainPrefs) ? ` Web domain preferences are applied automatically (${describeDomainPrefs(a.domainPrefs)}).` : ''}`,
        input_schema: {
          type: 'object',
          properties: {
            source: { type: 'string', enum: a.sources },
            query: { type: 'string' },
          },
          required: ['source', 'query'],
        },
      },
      label: (i) => `Searching ${getSource(String(i.source) as KnowledgeSourceId)?.name ?? String(i.source)} for "${String(i.query ?? '').slice(0, 80)}"`,
      async run(input) {
        const source = String(input.source) as KnowledgeSourceId;
        const query = String(input.query ?? '').trim();
        if (!a.sources.includes(source)) return { content: `Source "${source}" is not enabled for this query.`, summary: 'Source not enabled', isError: true };
        if (!query) return { content: 'Empty query.', summary: 'Empty query', isError: true };
        const items = await searchKnowledgeSource(scope.workspaceId, registry, source, query, 5, a.filters?.get(source)?.filters, a.domainPrefs);
        if (!items.length) return { content: `No results from ${getSource(source).name}.`, summary: 'No results', count: 0 };
        return {
          content: items.map((i) => formatCitable(i, 2000)).join('\n\n'),
          summary: `${items.length} result${items.length === 1 ? '' : 's'} from ${getSource(source).name}`,
          count: items.length,
        };
      },
    });
  }
  return tools;
}

// Phase 2 (Connectors): allowed MCP connector tools, named mcp__<slug>__<tool>. Confirm-required tools are
// offered but never executed in Assist (the result tells the user to run the request as an agent task).
export { makeConnectorAssistTools } from '../connectors/tools.js';
