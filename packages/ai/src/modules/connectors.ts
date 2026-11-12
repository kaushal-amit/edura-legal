// Phase 2 — owned by the Connectors agent. Implementation lives in packages/ai/src/connectors/.
export {
  ConnectorUrlError, assertSafeConnectorUrl, classifyAddress, connectorLocalhostAllowed,
  type AddressClass, type Resolver as ConnectorResolver, type SafeUrlOptions as ConnectorSafeUrlOptions,
} from '../connectors/ssrf.js';
export { checkScheduleOwnerAccess, type ScheduleAccessResult } from '../connectors/schedule-access.js'; // Phase 11 — S1 (F3)
// Phase 11 — S1 (F4): the shared SSRF-safe fetch for user-supplied URLs (feeds, webhooks, OIDC).
export {
  SAFE_FETCH_MAX_BYTES, SAFE_FETCH_MAX_REDIRECTS, SAFE_FETCH_TIMEOUT_MS, UnsafeUrlError, assertSafeFetchUrl, safeFetch,
  type SafeFetchOptions, type SafeFetchResult,
} from '../connectors/safe-fetch.js';
export {
  callMcpTool as callConnectorMcpTool, listMcpTools as listConnectorMcpTools, connectorErrorMessage,
  mcpContentToText as connectorContentToText, truncateConnectorText,
  type McpEndpoint as ConnectorMcpEndpoint, type McpCallOptions as ConnectorMcpCallOptions, type McpToolResult as ConnectorMcpToolResult,
} from '../connectors/client.js';
export { encryptConnectorAuth, decryptConnectorAuth } from '../connectors/secrets.js';
export {
  MAX_CONNECTOR_TOOLS, bindingsFor as connectorBindingsFor, connectorSlugs, connectorToolDef, executeConnectorCall,
  loadConnectorBindings, makeConnectorAssistTools, summarizeConnectorArgs, toToolInputSchema as connectorInputSchema,
  type ConnectorBinding, type ConnectorCallContext, type ConnectorCallOutcome,
} from '../connectors/tools.js';
export {
  ConnectorConfirmationPause, runConnectorToolLoop, confirmationQuestion as connectorConfirmationQuestion,
  type ConnectorLoopState,
} from '../connectors/agent-loop.js';
export {
  startScheduledAgentRun, autoApproveScheduledRun, scheduleMeta as agentScheduleMeta, type AgentScheduleMeta,
} from '../connectors/schedules.js';
// Phase 8 — S: connector governance (pinning, sanitising, groups, Assist confirmations).
export {
  connectorToolHash, blockedConnectorTools, pinTools as pinConnectorTools, diffToolPins as diffConnectorToolPins,
  sanitizeConnectorText, markUntrusted as markConnectorResultUntrusted, connectorGroupFilter, UNTRUSTED_RESULT_NOTE,
  createAssistConfirmation, getAssistConfirmation, decideAssistConfirmation, waitForAssistConfirmation, type AssistConfirmRecord,
} from '../connectors/governance.js';
export { ASSIST_DENIED_MESSAGE } from '../connectors/tools.js';
