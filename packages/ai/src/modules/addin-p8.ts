// Phase 8 — W: Word and Outlook add-in additions (context, preset actions, templates, memory feedback, Outlook agents and draft review).
// Implementation lives in packages/ai/src/addin-p8/.
export { resolveAddinContext, sourcesBlockOf } from '../addin-p8/context.js';
export type { AddinExtra, ResolvedAddinContext } from '../addin-p8/context.js';
export { runAddinPreset, prefillAddinTemplate } from '../addin-p8/run.js';
export {
  mockProofread, mockTranslateParagraphs, mockToTemplate, detectTemplateValues, redactSuggestions, redactionToken, fillSuggestions,
  collapseRepeats, mockPrefill, isKnownLanguage, REDACT_ENTITY_TYPES, PROOFREAD_INSTRUCTION, TO_TEMPLATE_INSTRUCTION, translateInstruction,
} from '../addin-p8/presets.js';
export {
  attachmentText, runOutlookCustomAgent, heuristicDraftReview, reviewAddinDraft, validateReviewIssues, ADDIN_REVIEW_SYSTEM, ADDIN_REVIEW_SCHEMA,
} from '../addin-p8/outlook.js';
export { analyzeAddinEditFeedback, inferEditPreference } from '../addin-p8/memory.js';
