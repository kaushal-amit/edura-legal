// Phase 8 — G (G6): agentic DMS search. The model plans a few queries against the user's own connected Drive or
// SharePoint account, narrows the hits (dates, folder, type, name), and either imports a handful straight into the
// thread or — when there are many — stops and shows them for review (the user picks what to import).
// Only the caller's own connection is used (tokens are personal), as with the manual "Search DMS" box.
import { and, desc, dmsAgentSearches, dmsConnections, eq, files, getDb } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import { saveUpload } from '@edura/retrieval';
import {
  DMS_AGENT_AUTO_IMPORT_MAX, DMS_AGENT_MAX_QUERIES, DMS_AGENT_MAX_RESULTS, DmsAgentFiltersSchema,
  type DmsAgentFilters, type DmsAgentSearchDTO, type DmsImportFileMetadata, type DmsSearchResultDTO,
} from '@edura/shared';
import { audit } from '../context.js';
import { DmsTokenSource, dmsImportBlocker, dmsRemoteClient, type DmsRemoteFile } from '../modules/channels.js';
import type { LoopTool } from './loop.js';

type ConnectionRow = typeof dmsConnections.$inferSelect;
type SearchRow = typeof dmsAgentSearches.$inferSelect;

/** The remote operations the agent needs (a subset of the Drive / Graph clients). */
export interface DmsAgentClient {
  search(query: string, limit?: number): Promise<DmsSearchResultDTO[]>;
  file(ref: string): Promise<DmsRemoteFile | null>;
  download(file: DmsRemoteFile): Promise<{ name: string; mimeType: string; buffer: Buffer }>;
}

let clientFactory: ((conn: ConnectionRow) => DmsAgentClient) | null = null;
/** Tests: replace the remote client (no network). */
export function setDmsAgentClientForTesting(f: ((conn: ConnectionRow) => DmsAgentClient) | null): void { clientFactory = f; }

function clientFor(conn: ConnectionRow): DmsAgentClient {
  if (clientFactory) return clientFactory(conn);
  const tokens = new DmsTokenSource({
    provider: conn.provider, workspaceId: conn.workspaceId, tokensEnc: conn.tokensEnc,
    save: async (enc) => { await getDb().update(dmsConnections).set({ tokensEnc: enc, status: 'active', error: null, updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id)); },
  });
  return dmsRemoteClient(conn.provider, tokens);
}

async function guarded<T>(conn: ConnectionRow, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const err = e as Error & { reconnect?: boolean };
    if (err.name === 'DmsAuthError' && err.reconnect) {
      await getDb().update(dmsConnections).set({ status: 'expired', error: err.message.slice(0, 300), updatedAt: new Date() }).where(eq(dmsConnections.id, conn.id));
    }
    throw e;
  }
}

/** The caller's own active DMS connection (the most recently used), or a named one when it is theirs. */
export async function ownDmsConnection(workspaceId: string, userId: string, connectionId?: string | null): Promise<ConnectionRow | null> {
  const rows = await getDb().select().from(dmsConnections)
    .where(and(eq(dmsConnections.workspaceId, workspaceId), eq(dmsConnections.userId, userId), eq(dmsConnections.status, 'active')))
    .orderBy(desc(dmsConnections.updatedAt));
  return (connectionId ? rows.find((r) => r.id === connectionId) : rows[0]) ?? null;
}

/** Up to DMS_AGENT_MAX_QUERIES distinct, trimmed queries. */
export function normaliseDmsQueries(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const out: string[] = [];
  for (const q of list) {
    const s = String(q ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, DMS_AGENT_MAX_QUERIES);
}

export function parseDmsFilters(raw: unknown): DmsAgentFilters {
  const r = DmsAgentFiltersSchema.safeParse(raw ?? {});
  if (r.success) return r.data;
  // Keep the valid parts of a partly wrong filter object.
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: DmsAgentFilters = {};
  for (const k of ['modifiedAfter', 'modifiedBefore', 'folder', 'nameContains'] as const) {
    const one = DmsAgentFiltersSchema.shape[k].safeParse(o[k]);
    if (one.success && one.data) out[k] = one.data;
  }
  const ft = DmsAgentFiltersSchema.shape.fileTypes.safeParse(o.fileTypes);
  if (ft.success && ft.data) out.fileTypes = ft.data;
  return out;
}

/** Narrow search hits by date, folder / site, file type and name (results without the field are kept for dates). */
export function narrowDmsResults(results: DmsSearchResultDTO[], f: DmsAgentFilters): DmsSearchResultDTO[] {
  const types = (f.fileTypes ?? []).map((t) => t.toLowerCase().replace(/^\./, ''));
  const folder = f.folder?.toLowerCase();
  const name = f.nameContains?.toLowerCase();
  return results.filter((r) => {
    const day = r.modifiedAt ? r.modifiedAt.slice(0, 10) : null;
    if (day && f.modifiedAfter && day < f.modifiedAfter) return false;
    if (day && f.modifiedBefore && day > f.modifiedBefore) return false;
    if (folder && !(r.location ?? '').toLowerCase().includes(folder)) return false;
    if (name && !r.name.toLowerCase().includes(name)) return false;
    if (types.length) {
      const ext = r.name.includes('.') ? r.name.split('.').pop()!.toLowerCase() : '';
      if (!types.includes(ext)) return false;
    }
    return true;
  });
}

/** Merge per-query hits (first occurrence wins), cap the total. */
export function mergeDmsResults(perQuery: DmsSearchResultDTO[][]): DmsSearchResultDTO[] {
  const seen = new Set<string>();
  const out: DmsSearchResultDTO[] = [];
  for (const list of perQuery) for (const r of list) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out.slice(0, DMS_AGENT_MAX_RESULTS);
}

export function toDmsAgentSearchDTO(row: SearchRow, conn: Pick<ConnectionRow, 'provider' | 'accountEmail'>): DmsAgentSearchDTO {
  return {
    id: row.id, threadId: row.threadId, connectionId: row.connectionId, provider: conn.provider, accountEmail: conn.accountEmail ?? null,
    queries: row.queries, filters: row.filters as DmsAgentFilters, results: row.results as DmsSearchResultDTO[], status: row.status,
    importedFileIds: row.importedFileIds, createdAt: row.createdAt.toISOString(),
  };
}

export interface DmsImportOutcome { files: (typeof files.$inferSelect)[]; skipped: { id: string; name: string; reason: string }[] }

/** Download the chosen remote files into the thread (as attachments) and queue ingestion. Audited per file. */
export async function importDmsRefs(a: {
  workspaceId: string; userId: string; threadId: string; connection: ConnectionRow; ids: string[]; via: 'agent' | 'review';
}): Promise<DmsImportOutcome> {
  const client = clientFor(a.connection);
  const out: DmsImportOutcome = { files: [], skipped: [] };
  for (const ref of [...new Set(a.ids)].slice(0, 10)) {
    const f = await guarded(a.connection, () => client.file(ref));
    if (!f) { out.skipped.push({ id: ref, name: ref, reason: 'Not found, or not a file that can be exported' }); continue; }
    const blocker = dmsImportBlocker(f.name, f.size);
    if (blocker) { out.skipped.push({ id: ref, name: f.name, reason: blocker }); continue; }
    const dl = await guarded(a.connection, () => client.download(f));
    let row: typeof files.$inferSelect;
    try {
      row = await saveUpload({ workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId, name: dl.name, mimeType: dl.mimeType, buffer: dl.buffer });
    } catch (e) {
      const err = e as Error & { statusCode?: number };
      if (err.name === 'UploadValidationError' || err.statusCode === 400) { out.skipped.push({ id: ref, name: f.name, reason: err.message }); continue; }
      throw e;
    }
    const dmsImport: DmsImportFileMetadata = { provider: a.connection.provider, connectionId: a.connection.id, remoteId: ref, webUrl: f.webUrl || null, importedAt: new Date().toISOString() };
    const [updated] = await getDb().update(files).set({ metadata: { ...(row.metadata ?? {}), dmsImport, sourceUrl: f.webUrl || null } }).where(eq(files.id, row.id)).returning();
    await enqueueIngest({ fileId: row.id }).catch((e: Error) => console.warn(`[ai] dms agent: enqueue ingest ${row.id}: ${e.message}`));
    await audit({ workspaceId: a.workspaceId, userId: a.userId, action: 'file.upload', resourceType: 'file', resourceId: row.id, metadata: { name: row.name, threadId: a.threadId, source: `dms:${a.connection.provider}`, via: `dms_agent:${a.via}` } });
    out.files.push(updated ?? row);
  }
  return out;
}

export interface DmsAgentRunResult { search: DmsAgentSearchDTO; imported: DmsImportOutcome | null }

/** Plan → search → narrow → (auto-import a few | pause for review). Persists the run. */
export async function runDmsAgentSearch(a: {
  workspaceId: string; userId: string; threadId: string | null; queries: string[]; filters: DmsAgentFilters;
  connectionId?: string | null; autoImport?: boolean;
}): Promise<DmsAgentRunResult> {
  const conn = await ownDmsConnection(a.workspaceId, a.userId, a.connectionId);
  if (!conn) throw new Error('No connected document system. Connect Google Drive or SharePoint in Settings → Integrations.');
  const client = clientFor(conn);
  const queries = normaliseDmsQueries(a.queries);
  if (!queries.length) throw new Error('No search queries.');
  const perQuery: DmsSearchResultDTO[][] = [];
  for (const q of queries) perQuery.push(await guarded(conn, () => client.search(q, 25)));
  const results = narrowDmsResults(mergeDmsResults(perQuery), a.filters);
  const importable = results.filter((r) => r.importable);
  const auto = (a.autoImport ?? true) && !!a.threadId && importable.length > 0 && importable.length <= DMS_AGENT_AUTO_IMPORT_MAX;
  const [row] = await getDb().insert(dmsAgentSearches).values({
    workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId, connectionId: conn.id, queries, filters: a.filters, results,
    status: results.length === 0 ? 'empty' : 'review',
  }).returning();
  await audit({ workspaceId: a.workspaceId, userId: a.userId, action: 'dms.agent_search', resourceType: 'dms_agent_search', resourceId: row!.id, metadata: { queries, filters: a.filters, results: results.length, threadId: a.threadId, provider: conn.provider } });
  let imported: DmsImportOutcome | null = null;
  let saved = row!;
  if (auto) {
    imported = await importDmsRefs({ workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId!, connection: conn, ids: importable.map((r) => r.id), via: 'agent' });
    const [u] = await getDb().update(dmsAgentSearches).set({ status: 'imported', importedFileIds: imported.files.map((f) => f.id), updatedAt: new Date() })
      .where(eq(dmsAgentSearches.id, saved.id)).returning();
    saved = u ?? saved;
    await audit({ workspaceId: a.workspaceId, userId: a.userId, action: 'dms.agent_import', resourceType: 'dms_agent_search', resourceId: saved.id, metadata: { imported: imported.files.length, skipped: imported.skipped.length, auto: true } });
  }
  return { search: toDmsAgentSearchDTO(saved, conn), imported };
}

function describeResults(results: DmsSearchResultDTO[], max = 25): string {
  return results.slice(0, max).map((r, i) => `${i + 1}. ${r.name}${r.location ? ` — ${r.location}` : ''}${r.modifiedAt ? ` (modified ${r.modifiedAt.slice(0, 10)})` : ''}${r.importable ? '' : ` [cannot import: ${r.reason}]`}`).join('\n');
}

/** The `search_dms` Assist tool (only offered when the user has an active connection of their own). */
export function makeDmsAssistTools(a: { workspaceId: string; userId: string; threadId: string; provider: string }): LoopTool[] {
  const name = a.provider === 'google_drive' ? 'Google Drive' : 'SharePoint / OneDrive';
  return [{
    def: {
      name: 'search_dms',
      description: `Search the user's connected document system (${name}) and bring matching files into this conversation. Plan 1-${DMS_AGENT_MAX_QUERIES} short keyword queries (party names, document types, matter names) and narrow with filters. When ${DMS_AGENT_AUTO_IMPORT_MAX} or fewer files match they are imported into the thread right away (they become searchable once processed, usually within a minute); when more match, the search pauses and the user is shown the list to choose from — then tell the user to review the list, and suggest narrower filters. Narrowing by author is not supported by the provider search.`,
      input_schema: {
        type: 'object',
        properties: {
          queries: { type: 'array', items: { type: 'string' }, description: 'Keyword queries, most specific first.' },
          filters: {
            type: 'object',
            properties: {
              modifiedAfter: { type: 'string', description: 'YYYY-MM-DD' },
              modifiedBefore: { type: 'string', description: 'YYYY-MM-DD' },
              folder: { type: 'string', description: 'Part of the folder path or site name.' },
              fileTypes: { type: 'array', items: { type: 'string' }, description: 'Extensions such as pdf, docx.' },
              nameContains: { type: 'string' },
            },
          },
        },
        required: ['queries'],
      },
    },
    label: (i) => `Searching ${name} for ${normaliseDmsQueries(i.queries).map((q) => `"${q}"`).join(', ').slice(0, 120)}`,
    async run(input) {
      const queries = normaliseDmsQueries(input.queries);
      if (!queries.length) return { content: 'Give at least one query.', summary: 'No query', isError: true };
      const filters = parseDmsFilters(input.filters);
      let r: DmsAgentRunResult;
      try {
        r = await runDmsAgentSearch({ workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId, queries, filters });
      } catch (e) {
        return { content: `The document system search failed: ${(e as Error).message.slice(0, 300)}`, summary: 'Search failed', isError: true };
      }
      const { search, imported } = r;
      if (!search.results.length) return { content: `No files in ${name} matched ${queries.join(' / ')} with those filters. Try broader queries or fewer filters.`, summary: 'No matching files', count: 0 };
      if (imported) {
        return {
          content: `Imported ${imported.files.length} file(s) from ${name} into this conversation (processing now; they can be searched with search_documents on the next turn):\n${imported.files.map((f) => `- ${f.name} (fileId: ${f.id})`).join('\n')}${imported.skipped.length ? `\nSkipped: ${imported.skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}` : ''}`,
          summary: `Imported ${imported.files.length} file${imported.files.length === 1 ? '' : 's'} from ${name}`,
          count: imported.files.length,
        };
      }
      return {
        content: `${search.results.length} files matched — more than ${DMS_AGENT_AUTO_IMPORT_MAX}, so nothing was imported. The user now sees the list (review id ${search.id}) and can pick files to import. Tell them to review the list, and offer narrower filters. First results:\n${describeResults(search.results)}`,
        summary: `${search.results.length} files found in ${name} — waiting for your review`,
        count: search.results.length,
      };
    },
  }];
}
