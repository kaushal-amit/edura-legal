// Phase 4 — Agent Builder: AI functions (agent B, see docs/05-phase4-contracts.md §3 "B").
// Custom-agent runs execute in ../agents (map step, nudges); this module is the public surface.
export {
  agentAccessFor as customAgentAccessFor,
  agentShareLevels as customAgentShareLevels, // Phase 8 — P
  agentConfig as customAgentConfig,
  agentConfigAt as customAgentConfigAt,
  agentHistory as customAgentHistory,
  agentMeta as customAgentMeta,
  levelAtLeast as customAgentLevelAtLeast,
  resolveAgentAccess as resolveCustomAgentAccess,
  runnableAgents as runnableCustomAgents,
  roleMayRun as customAgentRoleMayRun,
  versionToRun as customAgentVersionToRun,
  setCustomAgentKnowledgeFilter,
  filterKnowledgeForRunner as filterCustomAgentKnowledge,
  readablePlaybookIds as customAgentReadablePlaybookIds,
} from '../agent-builder/access.js';
export type {
  AgentAccess as CustomAgentAccess, CustomAgentRow, CustomAgentHistoryEntry, CustomAgentMeta,
  KnowledgeFilter as CustomAgentKnowledgeFilter, KnowledgeRefs as CustomAgentKnowledgeRefs,
} from '../agent-builder/access.js';
export {
  buildCustomAgentPlan, createCustomAgentRun, normaliseAgentInputs as normaliseCustomAgentInputs,
  parsePromptInputs as parseCustomAgentPromptInputs, requiredInputKeys as customAgentRequiredInputs,
} from '../agent-builder/plan.js';
export type { CreatedCustomAgentRun } from '../agent-builder/plan.js';
export { mentionedHandle as customAgentMentionedHandle, startMentionedAgentRun } from '../agent-builder/assist.js';
export { suggestCustomAgent, heuristicAgentMatch, AGENT_SUGGEST_SCHEMA } from '../agent-builder/suggest.js';
export type { SuggestCandidate as CustomAgentSuggestCandidate } from '../agent-builder/suggest.js';
export { templateSections as customAgentTemplateSections, mockTemplateReply as customAgentMockReply } from '../agent-builder/template.js';
