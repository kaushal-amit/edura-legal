// Phase 8 - H barrel: organisation context, playbook interview, Watch gap analysis, matter facts.
export { organisationContextBlock, invalidateOrgContextCache, renderOrgContext, ORG_CONTEXT_BLOCK_MAX_CHARS } from './context-p8.js';
export { defaultInterviewQuestions, generateInterviewQuestions, interviewToRules, mockInterviewRules, splitAnswer } from './playbook-p7/interview.js';
export type { InterviewQ, InterviewA } from './playbook-p7/interview.js';
export { analyzeWatchGap, mockGapFindings, gapQuery } from './watch/gap.js';
export type { GapFinding, GapResult } from './watch/gap.js';
export { syncMatterFacts, registerFactDependent, removeFactDependent, groupMatterFacts, rollupStatus } from './chronology/matter-facts.js';
export type { MatterFactsSyncResult } from './chronology/matter-facts.js';
export { runWatchGapForMatch, profileGapProjects } from './watch/gap-run.js';
export type { WatchGapRow } from './watch/gap-run.js';
