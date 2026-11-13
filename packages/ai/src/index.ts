// LLM providers & routing
export {
  getLLM, isMockLLM, callLLM, setLLMForTesting, setUsageSinkForTesting,
  AnthropicProvider, MockProvider, MOCK_PREFIX,
  // Phase 5 policy hooks
  setPromptFilter, setUsageGuard, PolicyBlockedError, UsageLimitError, setModelEndpointResolver,
  // Phase 8 — S (Q2)
  mockLlmStartupProblem, assertModelConfigured,
  // Amazon Bedrock provider (LLM_PROVIDER=bedrock)
  BedrockProvider, currentLlmProvider, currentLlmProviderLabel, activeLlmProvider, llmProviderKind, llmProviderLabel,
  llmProviderProblem, bedrockConfig, bedrockModelFor, isBedrockModelId, BEDROCK_DEFAULT_MODELS,
} from './llm/index.js';
export type { ActiveLlmProvider, LlmProviderKind, BedrockApi, BedrockConfig } from './llm/index.js';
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
export * from './modules/documents.js';
// Phase 7 — G1 feature controls
export { featureEnabled, featureFlagsFor, invalidateFeatureCache } from './features.js';
// Phase 7 — F (file outputs, Outlook agents, memory)
export * from './files-p7.js';
export * from './memory-p7.js';
export * from './outlook-p7.js';
// Phase 7 — A (Assist upgrades)
export * from './modules/assist-p7.js';
// Phase 7 — D (playbook review upgrades)
export * from './modules/playbook-p7.js';
// Review grid — Phase 7 — B
export * from './grid-p7.js';

// Phase 7 - background exports (API + worker)
export * from './exports-p7.js';

// Phase 8 — M (email transport status, cost attribution)
export * from './email-p8.js';
export * from './cost-attribution-p8.js';

// Phase 8 - H
export * from './p8-h.js';

// Phase 8 — W (Word and Outlook add-ins)
export * from './modules/addin-p8.js';

// Phase 8 — G (grids in Assist, DMS and Vault agents, suggestions, library templates)
export * from './modules/assist-p8.js';
// Phase 8 — I (ingest vision, Unicode PDF output)
export { registerIngestVision, unregisterIngestVision, describeIngestImage, ingestVisionMockText } from './ingest-vision.js';

// Phase 8 — F (Office editing, export formatting, workflow builder)
export * from './modules/office-p8.js';

// Phase 11 — B1 (plans, entitlements, seats, credits, invoices)
export * from './billing-p11/index.js';

// Phase 11 — B3 (preview terms, optional AI services, Insights reports and weekly questions)
export * from './preview-p11.js';

// Phase 11 — B5 (agent guardrails, simulation sandbox)
export * from './guardrails/index.js';

// Phase 13 — L1 (Ask Legal business self-service)
export * from './ask-legal/index.js';

// Phase 13 — V (answer feedback, value realisation, adoption analytics)
export * from './value-p13/index.js';

// Phase 14 — M (client-email mode)
export * from './client-email-p14.js';

// Phase 14 — P1 ("We act for" party context)
export * from './party-p14.js';
// Phase 14 — P3 (case-law connection per workspace, citation coverage and proposition checks)
export * from './caselaw-p14.js';
export { extractAllCitations, extractNonUsCitations, groupCitations } from './citator/extract-p14.js';
export type { FoundCitation, CitationGroup, CitationKind } from './citator/extract-p14.js';
export { planCoverage, nonUsResults, mergeParallel, checkPropositions, NOT_COVERED_REASON } from './citator/coverage-p14.js';
export type { PropositionSourceProvider } from './citator/coverage-p14.js';
export { checkProposition, heuristicPropositionAssessor, llmPropositionAssessor } from './citator/proposition.js';
export * from './grid-risk-p14.js'; // Phase 14 — P3 (review-grid risk flags)
