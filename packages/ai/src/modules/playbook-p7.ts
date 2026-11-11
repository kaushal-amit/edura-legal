// Phase 7 — D (playbook review upgrades). Implementation lives in packages/ai/src/playbook-p7/.
export {
  analyzeContractRuleP7, analyzeTextRuleP7, applyReviewPolicy, classifyClause, effectiveRule, mockRuleFindingP7,
  ruleContextBlock, textPassages, DEFAULT_P7_CONTEXT,
} from '../playbook-p7/analyze.js';
export type { P7ReviewContext, P7RuleResult } from '../playbook-p7/analyze.js';
export {
  builderPassages, builderTurn, builderReviewRule, builderDefaults, citeSources as builderCiteSources, mockBuilderDraft,
  mockBuilderTurn, normaliseBuilderRules, testDraftPlaybook,
} from '../playbook-p7/builder.js';
export type { BuilderSourceText, BuilderPassage } from '../playbook-p7/builder.js';
export { buildReviewMemoDocx, reviewMemoMarkdown } from '../playbook-p7/memo.js';
export type { MemoInput as ReviewMemoInput, MemoFinding as ReviewMemoFinding } from '../playbook-p7/memo.js';
export {
  suggestAddinAlternatives, validateAlternatives as validateAddinAlternatives, mockAlternatives as mockAddinAlternatives,
  runWordCustomAgent, wordPassages,
} from '../playbook-p7/addin.js';
export type { AddinP7Playbook } from '../playbook-p7/addin.js';
