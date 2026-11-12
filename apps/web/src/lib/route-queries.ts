// Shared query definitions for the first data query of each main page and of the common detail pages.
// A page and anything that prefetches it (sidebar hover, list-row hover, Ctrl+K) use the same factory, so they share
// one cache entry: same key, same fetcher, same freshness. Page-only options (polling, placeholderData, enabled) stay
// in the page and are spread on top: `useQuery({ ...mattersQuery(status), placeholderData: keepPreviousData })`.
//
// prefetchRouteData(qc, href, ctx) maps an href to those factories. prefetchQuery skips anything still fresh
// (default staleTime 30s, src/app/providers.tsx), so calling it on every hover never double-fetches.
import { infiniteQueryOptions, queryOptions, type QueryClient } from '@tanstack/react-query';
import type {
  AgentRunDetailDTO, AgentRunDTO, ChronologyDetailDTO, ChronologySummaryDTO, ContractDetailDTO, ContractSummaryDTO, DocumentDetailDTO,
  DocumentSummaryDTO, GridHomeFilter, GridHomeItemDTO, InsightGroupBy, InsightMetric, InsightsOverviewDTO, InsightsSeriesDTO,
  IntakeRequestDetailDTO, IntakeRequestSummaryDTO, LibraryAllDTO, MatterDetailDTO, MatterStatus, MatterSummaryDTO, NotificationGroup,
  NotificationHubDTO, ProjectDTO, ResearchConfigDTO, ResearchRunDTO, ResearchRunSummaryDTO, SpaceDetailDTO, SpaceDTO, ThreadSummaryDTO, WatchFeedDTO,
  WatchProfileDTO, WorkflowDTO, WorkspaceRole,
} from '@edura/shared';
import { api } from './api';

// ---- Lists (first query of each main page) ----

export const threadsQuery = () => queryOptions({ queryKey: ['threads'], queryFn: () => api.get<ThreadSummaryDTO[]>('/threads') });
export const projectsQuery = () => queryOptions({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects') });
export const documentsQuery = () => queryOptions({ queryKey: ['documents'], queryFn: () => api.get<DocumentSummaryDTO[]>('/documents') });
export const gridsHomeQuery = (filter: GridHomeFilter = 'all') =>
  queryOptions({ queryKey: ['grids-home', filter], queryFn: () => api.get<GridHomeItemDTO[]>(`/grids?filter=${filter}`) });
/** Matters list; the page opens on "open" matters. */
export const mattersQuery = (status: MatterStatus | '' = 'open') =>
  queryOptions({ queryKey: ['matters', status], queryFn: () => api.get<MatterSummaryDTO[]>('/matters' + (status ? `?status=${status}` : '')) });
export const contractsQuery = () => queryOptions({ queryKey: ['contracts'], queryFn: () => api.get<ContractSummaryDTO[]>('/contracts') });
export const chronologiesQuery = () => queryOptions({ queryKey: ['chronologies'], queryFn: () => api.get<ChronologySummaryDTO[]>('/chronologies') });
export const researchConfigQuery = () =>
  queryOptions({ queryKey: ['research-config'], queryFn: () => api.get<ResearchConfigDTO>('/research/config'), staleTime: 60_000 });
export const researchRunsQuery = () => queryOptions({ queryKey: ['research-runs'], queryFn: () => api.get<ResearchRunSummaryDTO[]>('/research') });
export const workflowsQuery = () => queryOptions({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows') });
export const agentRunsQuery = () => queryOptions({ queryKey: ['agent-runs'], queryFn: () => api.get<AgentRunDTO[]>('/agents/runs') });
export const spacesQuery = () => queryOptions({ queryKey: ['spaces'], queryFn: () => api.get<SpaceDTO[]>('/spaces') });
export const watchProfilesQuery = () => queryOptions({ queryKey: ['watch', 'profiles'], queryFn: () => api.get<WatchProfileDTO[]>('/watch/profiles') });
export const watchFeedsQuery = () => queryOptions({ queryKey: ['watch', 'feeds'], queryFn: () => api.get<WatchFeedDTO[]>('/watch/feeds') });

/** Intake queue filters (components/intake/hooks.ts). Empty values are left out of the request. */
export interface IntakeRequestFilters {
  view?: 'triage' | 'mine' | 'all' | 'resolved';
  status?: string;
  assignee?: string;
  priority?: string;
  typeId?: string;
  q?: string;
}
function intakeQs(f: IntakeRequestFilters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}
export const intakeRequestsQuery = (f: IntakeRequestFilters) =>
  queryOptions({ queryKey: ['intake', 'requests', f], queryFn: () => api.get<IntakeRequestSummaryDTO[]>(`/intake/requests${intakeQs(f)}`) });
/** The view the intake page opens on: team members triage, everyone else sees their own requests. */
export const intakeDefaultView = (role: WorkspaceRole | undefined): IntakeRequestFilters['view'] =>
  role === 'owner' || role === 'admin' || role === 'member' ? 'triage' : 'all';

/** Unified library (components/library-p8/LibraryAll.tsx); the page opens on kind "all" with no search. */
export const libraryAllQuery = (kind = 'all', q = '', practiceArea = '') =>
  queryOptions({
    queryKey: ['library-all', { kind, q, practiceArea }],
    queryFn: () => {
      const p = new URLSearchParams({ kind });
      if (q) p.set('q', q);
      if (practiceArea) p.set('practiceArea', practiceArea);
      return api.get<LibraryAllDTO>(`/library/all?${p.toString()}`);
    },
  });

export const INSIGHTS_DEFAULT_DAYS = 30;
export const insightsOverviewQuery = (days = INSIGHTS_DEFAULT_DAYS) =>
  queryOptions({ queryKey: ['insights', 'overview', days], queryFn: () => api.get<InsightsOverviewDTO>(`/insights/overview?days=${days}`) });
export const insightsTimeseriesQuery = (metric: InsightMetric = 'feature_actions', groupBy: InsightGroupBy = 'feature', days = INSIGHTS_DEFAULT_DAYS) =>
  queryOptions({
    queryKey: ['insights', 'timeseries', { metric, groupBy, days }],
    queryFn: () => api.get<InsightsSeriesDTO>(`/insights/timeseries?metric=${metric}&groupBy=${groupBy}&days=${days}`),
  });

export type NotificationFilter = NotificationGroup | 'all';
export const notificationHubQuery = (filter: NotificationFilter = 'all', unreadOnly = false) =>
  infiniteQueryOptions({
    queryKey: ['notification-hub', filter, unreadOnly],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '30' });
      if (filter !== 'all') p.set('group', filter);
      if (unreadOnly) p.set('unread', '1');
      if (pageParam) p.set('cursor', pageParam);
      return api.get<NotificationHubDTO>(`/notifications/hub?${p}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

// ---- Details (first query of each detail page) ----

export const projectQuery = (id: string) => queryOptions({ queryKey: ['project', id], queryFn: () => api.get<ProjectDTO>('/projects/' + id) });
export const matterQuery = (id: string) => queryOptions({ queryKey: ['matter', id], queryFn: () => api.get<MatterDetailDTO>('/matters/' + id) });
export const contractQuery = (id: string) => queryOptions({ queryKey: ['contract', id], queryFn: () => api.get<ContractDetailDTO>(`/contracts/${id}`) });
export const chronologyQuery = (id: string) => queryOptions({ queryKey: ['chronology', id], queryFn: () => api.get<ChronologyDetailDTO>(`/chronologies/${id}`) });
export const researchRunQuery = (id: string) => queryOptions({ queryKey: ['research-run', id], queryFn: () => api.get<ResearchRunDTO>(`/research/${id}`) });
export const agentRunQuery = (id: string) => queryOptions({ queryKey: ['agent-run', id], queryFn: () => api.get<AgentRunDetailDTO>('/agents/runs/' + id) });
export const documentQuery = (id: string) => queryOptions({ queryKey: ['document', id], queryFn: () => api.get<DocumentDetailDTO>(`/documents/${id}`) });
export const workflowQuery = (id: string) => queryOptions({ queryKey: ['workflow', id], queryFn: () => api.get<WorkflowDTO>('/workflows/' + id) });
export const spaceQuery = (id: string) => queryOptions({ queryKey: ['space', id], queryFn: () => api.get<SpaceDetailDTO>(`/spaces/${id}`) });
export const intakeRequestQuery = (id: string) =>
  queryOptions({ queryKey: ['intake', 'request', id], queryFn: () => api.get<IntakeRequestDetailDTO>(`/intake/requests/${id}`) });

// ---- href → queries ----

export interface RouteQueryContext { role?: WorkspaceRole }

const isAdmin = (role?: WorkspaceRole) => role === 'owner' || role === 'admin';

type Prefetcher = (qc: QueryClient, id: string) => Promise<void>;
const detail = <T,>(f: (id: string) => T): Prefetcher => (qc, id) => qc.prefetchQuery(f(id) as Parameters<QueryClient['prefetchQuery']>[0]);
/** Detail routes: first path segment → factory. Sub-pages (e.g. /contracts/playbooks) are not ids and are skipped. */
const DETAIL: Record<string, { prefetch: Prefetcher; reserved?: string[] }> = {
  vault: { prefetch: detail(projectQuery), reserved: ['recycle'] },
  matters: { prefetch: detail(matterQuery) },
  contracts: { prefetch: detail(contractQuery), reserved: ['obligations', 'playbooks', 'portfolio'] },
  chronologies: { prefetch: detail(chronologyQuery) },
  research: { prefetch: detail(researchRunQuery), reserved: ['cite-checks'] },
  agents: { prefetch: detail(agentRunQuery), reserved: ['builder', 'schedules'] },
  documents: { prefetch: detail(documentQuery) },
  workflows: { prefetch: detail(workflowQuery), reserved: ['new'] },
  spaces: { prefetch: detail(spaceQuery) },
  intake: { prefetch: detail(intakeRequestQuery) },
};

/**
 * Warm the data an href's page reads first. Returns without doing anything for pages with no shared query, for
 * pages this role cannot open, and for data that is still fresh. Errors are swallowed (the page shows its own).
 */
export function prefetchRouteData(qc: QueryClient, href: string, ctx: RouteQueryContext): Promise<unknown> {
  const path = href.split(/[?#]/)[0] ?? href;
  const role = ctx.role;
  const guest = role === 'guest';
  const all = (...qs: Promise<unknown>[]) => Promise.all(qs).catch(() => undefined);
  switch (path) {
    case '/':
      if (guest) return Promise.resolve();
      return all(qc.prefetchQuery(threadsQuery()), qc.prefetchQuery(projectsQuery()), qc.prefetchQuery(gridsHomeQuery('all')), qc.prefetchQuery(workflowsQuery()));
    case '/vault': return all(qc.prefetchQuery(projectsQuery()));
    case '/documents': return all(qc.prefetchQuery(documentsQuery()));
    case '/grids': return all(qc.prefetchQuery(gridsHomeQuery('all')));
    case '/matters': return all(qc.prefetchQuery(mattersQuery('open')));
    case '/contracts': return all(qc.prefetchQuery(contractsQuery()));
    case '/chronologies': return all(qc.prefetchQuery(chronologiesQuery()));
    case '/research': return all(qc.prefetchQuery(researchRunsQuery()), qc.prefetchQuery(researchConfigQuery()), qc.prefetchQuery(projectsQuery()));
    case '/intake': return guest ? Promise.resolve() : all(qc.prefetchQuery(intakeRequestsQuery({ view: intakeDefaultView(role) })));
    case '/workflows': return all(qc.prefetchQuery(workflowsQuery()));
    case '/agents': return all(qc.prefetchQuery(agentRunsQuery()));
    case '/library': return all(qc.prefetchQuery(libraryAllQuery()));
    case '/watch': return guest ? Promise.resolve() : all(qc.prefetchQuery(watchProfilesQuery()), qc.prefetchQuery(watchFeedsQuery()));
    case '/insights':
      return isAdmin(role) ? all(qc.prefetchQuery(insightsOverviewQuery()), qc.prefetchQuery(insightsTimeseriesQuery())) : Promise.resolve();
    case '/notifications': return all(qc.prefetchInfiniteQuery(notificationHubQuery()));
    case '/spaces': return all(qc.prefetchQuery(spacesQuery()));
  }
  const m = /^\/([a-z-]+)\/([^/]+)$/.exec(path);
  if (m) {
    const [, section, id] = m as unknown as [string, string, string];
    const d = DETAIL[section];
    if (d && !d.reserved?.includes(id) && !(guest && section === 'intake')) return all(d.prefetch(qc, id));
  }
  return Promise.resolve();
}
