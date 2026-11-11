// Phase 2 — owned by the Matters agent. Larger code lives in packages/ai/src/matters/.
export {
  draftMatterPlan, normalizeMatterPlan, mockMatterPlan, matterPlanJsonSchema, detectPracticeArea, suggestMatterName,
  MATTER_PLAN_SYSTEM,
} from '../matters/plan.js';
export type { DraftMatterPlanInput } from '../matters/plan.js';
export {
  syncMatterAgentTasks, sendMatterDueReminders, agentTaskOutcome, reminderRecipient, publishMatterNotification, matterTaskLink,
} from '../matters/sync.js';
