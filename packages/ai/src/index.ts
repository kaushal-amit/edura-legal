// LLM providers & routing
export {
  getLLM, isMockLLM, callLLM, setLLMForTesting, setUsageSinkForTesting,
  AnthropicProvider, MockProvider, MOCK_PREFIX,
  // Phase 5 policy hooks
  setPromptFilter, setUsageGuard, PolicyBlockedError, UsageLimitError, setModelEndpointResolver,
} from './llm/index.js';
export type { LLMProvider, ChatRequest, ChatResponse, ToolDef, TaskKind, UsageContext, PromptFilter, UsageGuard } from './llm/index.js';
export { modelFor, resolveTier, allModels, DEFAULT_MODELS } from './routing.js';

// Assist
export { runAssistTurn } from './assist/index.js';
export { improvePrompt, generateThreadTitle, summarizeFile } from './misc.js';

// Citations
export {
  CitationRegistry, buildCitations, sanitizeMarkers, stripMarkers, markerIndices, bestQuote, formatCitable, MarkerStreamFilter,
} from './citations.js';
export type { CitableItem } from './citations.js';
export { verifyCitations } from './verify.js';

// Review grid
export { proposeGridColumns, runGridCell, askGrid, analyzeCell, normalizeCellValue } from './grid.js';

// Agents & workflows
export { planAgentRun, executeAgentRun } from './agents/index.js';
export { draftWorkflow, SYSTEM_WORKFLOWS } from './workflows.js';
export type { SystemWorkflow } from './workflows.js';

// Export
export { markdownToDocx } from './docx.js';

// Phase 2 modules
export * from './modules/contracts.js';
export * from './modules/matters.js';
export * from './modules/watch.js';
export * from './modules/insights.js';
export * from './modules/connectors.js';
// Phase 3 modules
export * from './modules/chronology.js';
export * from './modules/intake.js';
export * from './modules/addin.js';
export * from './modules/scan.js';
// Phase 4 modules
export * from './modules/research.js';
export * from './modules/agent-builder.js';
export * from './modules/precedent.js';
export * from './modules/channels.js';
// Phase 5 modules
export * from './modules/graph.js';
export * from './modules/evals.js';
export * from './modules/live-sync.js';
export * from './modules/security.js';
