// Phase 2 — owned by the Contracts agent. Implementation lives in packages/ai/src/contracts/.
export { CONTRACT_PLAYBOOK_TEMPLATES } from '../contracts/templates.js';
export type { ContractPlaybookTemplate } from '../contracts/templates.js';
export {
  analyzeContractRule, summarizeContractFindings, detectContractIntake, extractContractObligations,
  generatePlaybookFromContract, anchorQuotesToClause, ruleQuery as contractRuleQuery,
} from '../contracts/analyze.js';
export type {
  ContractRuleResult, ContractSummaryFinding, ContractSummaryResult, ContractIntakeResult, ContractObligationResult,
  GeneratedPlaybook as ContractGeneratedPlaybook,
} from '../contracts/analyze.js';
export {
  runContractReview, prepareContractReview, finalizeContractReview, runContractObligations, waitForContractFile,
  latestContractVersion, toContractFindingDTO, contractRuleKey, CONTRACT_RULE_CONCURRENCY,
} from '../contracts/review.js';
export type { ContractReviewOutcome } from '../contracts/review.js';
export { buildRedlineDocx as buildContractRedlineDocx } from '../contracts/redline.js';
export { applyRedlineToDocx as applyContractRedlineToDocx } from '../contracts/redline-docx.js';
export type { RedlineChange as ContractRedlineChange, RedlineResult as ContractRedlineResult, RedlineUnplaced as ContractRedlineUnplaced } from '../contracts/redline.js';
export {
  mockRuleFinding as mockContractRuleFinding, locateClause as locateContractClause, resolveClauseText as resolveContractClauseText,
  findExact as findContractText, mockIntake as mockContractIntake, detectContractType, detectParties as detectContractParties,
} from '../contracts/heuristics.js';
export type { ContractRuleLike } from '../contracts/heuristics.js';
// Phase 4 — shared contract creation (API upload and intake worker).
export { createContractFromFile } from '../contracts/create.js';
export type { CreateContractFromFileInput, ContractRecord } from '../contracts/create.js';
