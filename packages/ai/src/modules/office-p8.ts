// Phase 8 — F: public surface of Office editing, export formatting / templates and the workflow builder additions.
export { extractOfficeUnits, applyOfficeChanges, rewriteParagraph, redistribute, diffWords, setCell, parseCellTarget, type OfficeUnit, type ApplyOutcome } from '../office-p8/ooxml.js';
export { planOfficeEdit, mockOfficeEdits, validateOfficeChanges, OFFICE_EDIT_SYSTEM } from '../office-p8/edit.js';
export {
  OfficeEditError, applyOfficeEdit, agentWritableProject, fileLineage, listFileVersions, officeEditDTO, proposeOfficeEdit,
  restoreFileVersion, saveFileVersion,
} from '../office-p8/versions.js';
export { applyDocxTemplate, inspectDocxTemplate } from '../office-p8/template.js';
export {
  currentExportContext, effectiveExportSettings, exportContextStore, exportDefaultsFor, exportPreferenceRows, resolveExportTemplate,
  withExportContext, type ExportContext, type ResolvedTemplate,
} from '../office-p8/prefs.js';
export { TransientStepError, isTransientError, resolveRetryPolicy, withRetry } from '../workflows-p8/retry.js';
export {
  mockAgentProposal, mockWorkflowProposal, proposeAgentChange, proposeWorkflowChange, type RunInsight,
} from '../workflows-p8/proposals.js';
export { WORKFLOW_STEP_GUIDE, WORKFLOW_SYSTEM_P8 } from '../workflows-p8/guide.js';
