// Phase 5 — Knowledge graph: AI functions. Owned by the Knowledge graph agent (see docs/06-phase5-contracts.md).
// Implementation lives in packages/ai/src/graph/.
export {
  upsertNode as upsertGraphNode, upsertEdge as upsertGraphEdge, anchorsOf as graphNodeAnchors, findPublicNodes as findPublicGraphNodes,
  nodesByIds as graphNodesByIds,
} from '../graph/store.js';
export type { Anchor as GraphAnchor, AnchorType as GraphAnchorType, KgNodeRow, KgEdgeRow, NodeInput as GraphNodeInput, EdgeInput as GraphEdgeInput } from '../graph/store.js';
export {
  EURLEX_SPARQL_DEFAULT, eurlexGraphClient, parseActResults, articleFromLocation, describeLocation as describeEurlexLocation,
  actInfoQuery, actRelationsQuery, actLocationsQuery,
} from '../graph/eurlex.js';
export type { ActInfo, ActRelation, EurlexGraphClient } from '../graph/eurlex.js';
export {
  ingestCiteResults, ingestCiteCheck, ingestCelex, ingestResearchRun, ingestContract, ingestMatter, ingestChronology, ingestWorkspace,
  runGraphJob, changedSince as graphChangedSince, staleActs as graphStaleActs, markRefreshFailed as markGraphRefreshFailed,
  normalizeEntityName, celexShortName, caseKey as graphCaseKey,
} from '../graph/ingest.js';
export type { IngestResult as GraphIngestResult, GraphJobOptions } from '../graph/ingest.js';
export {
  toNodeDTO as toGraphNodeDTO, toEdgeDTO as toGraphEdgeDTO, searchGraphNodes, graphStats, flagFor as graphFlagFor, flagsForNodes as graphFlagsForNodes,
  precedentFlags, buildTimeline as buildGraphTimeline, graphNodeDetail,
} from '../graph/read.js';
export type { VisibilityFilter as GraphVisibilityFilter } from '../graph/read.js';
export { expandAuthoritiesViaGraph, expansionText as graphExpansionText } from '../graph/expand.js';
export type { GraphExpansionItem } from '../graph/expand.js';
export { queueGraphJob, queueActRefresh, graphAutoIngestEnabled } from '../graph/enqueue.js';
