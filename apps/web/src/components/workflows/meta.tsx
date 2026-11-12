'use client';
import { useTranslations } from 'next-intl';
import { FileOutput, FilePen, FileSearch, GitBranch, Hand, PenLine, Plug, Sparkles, Table2, Telescope, TextCursorInput, type LucideIcon } from 'lucide-react';
import type { KnowledgeSourceId, WorkflowDefinition, WorkflowStep } from '@edura/shared';
import { isColumnValid } from '@/components/grid/ColumnEditor';
import { uid } from '@/components/vault/shared';

export type StepType = WorkflowStep['type'];

export const STEP_META: Record<StepType, { label: string; description: string; icon: LucideIcon }> = {
  input: { label: 'Ask for input', description: 'Collect text or documents from the person running the workflow.', icon: TextCursorInput },
  retrieve: { label: 'Find information', description: 'Search the selected documents or public legal sources.', icon: FileSearch },
  llm: { label: 'Analyse', description: 'Reason over what has been gathered so far.', icon: Sparkles },
  grid: { label: 'Review grid', description: 'Extract the same answers from every document.', icon: Table2 },
  checkpoint: { label: 'Human checkpoint', description: 'Pause for a person to review before continuing.', icon: Hand },
  draft: { label: 'Draft document', description: 'Write a document from the results.', icon: PenLine },
  // Phase 8 — F
  branch: { label: 'Branch', description: 'Decide yes or no on an earlier step and skip the steps of the other path.', icon: GitBranch },
  file_output: { label: 'Save as a file', description: 'Save an earlier step as Word, Excel, PowerPoint or PDF in the Vault.', icon: FileOutput },
  deep_analysis: { label: 'Deep analysis', description: 'Plan sub-questions, run several searches and write a cited report.', icon: Telescope },
  connector: { label: 'Connector tool', description: 'Call an allowed connector (MCP) tool; confirmed calls pause for a person.', icon: Plug },
  office_edit: { label: 'Edit Office files', description: 'Edit the Word, Excel or PowerPoint files in scope in place, as new versions.', icon: FilePen },
};
export const STEP_TYPES = Object.keys(STEP_META) as StepType[];

export const SOURCE_LABELS: Record<KnowledgeSourceId, string> = {
  edgar: 'SEC EDGAR',
  eurlex: 'EUR-Lex',
  courtlistener: 'CourtListener',
  ecfr: 'eCFR',
  uk_legislation: 'UK legislation',
  web: 'Web search',
};

export function newStep(type: StepType): WorkflowStep {
  const id = uid('step');
  switch (type) {
    case 'input': return { id, type, title: 'Provide details', prompt: '', accept: 'text' };
    case 'retrieve': return { id, type, title: 'Find relevant passages', query: '', sources: [] };
    case 'llm': return { id, type, title: 'Analyse', prompt: '', modelTier: 'standard' };
    case 'grid': return { id, type, title: 'Review documents', columns: [{ title: '', prompt: '', type: 'text' }] };
    case 'checkpoint': return { id, type, title: 'Review before continuing', instructions: '' };
    case 'draft': return { id, type, title: 'Draft the document', prompt: '' };
    // Phase 8 — F
    case 'branch': return { id, type, title: 'Decide the next steps', condition: { mode: 'model', stepId: '', question: '' }, ifTrue: [], ifFalse: [] };
    case 'file_output': return { id, type, title: 'Save the deliverable', format: 'docx', saveTo: 'project', includeCitations: true };
    case 'deep_analysis': return { id, type, title: 'Research the question', question: '', sources: [], jurisdictions: [], maxSearches: 8 };
    case 'connector': return { id, type, title: 'Call a connector tool', connectorId: '', tool: '', instructions: '' };
    case 'office_edit': return { id, type, title: 'Update the documents', instructions: '', fileTypes: ['docx', 'xlsx', 'pptx'], maxFiles: 3 };
  }
}

/** One-line description of what a step does, for outlines. */
export function stepSummary(s: WorkflowStep, t?: (key: string) => string): string {
  const tr = (k: string, d: string) => (t ? t('summary.' + k) : d);
  switch (s.type) {
    case 'input': return s.prompt || (s.accept === 'files' ? tr('asksDocs', 'Asks for documents') : tr('asksText', 'Asks for text'));
    case 'retrieve': return s.query || tr('searches', 'Searches for relevant material');
    case 'llm': return s.prompt;
    case 'grid': return s.columns.map((c) => c.title).filter(Boolean).join(' · ') || tr('noColumns', 'No columns yet');
    case 'checkpoint': return s.instructions;
    case 'draft': return s.prompt;
    // Phase 8 — F
    case 'branch': return s.condition.mode === 'model' ? s.condition.question : `${s.condition.operator.replace(/_/g, ' ')} ${s.condition.value ?? ''}`.trim();
    case 'file_output': return `.${s.format}${s.fileName ? ` · ${s.fileName}` : ''}`;
    case 'deep_analysis': return s.question;
    case 'connector': return s.tool ? `${s.tool}${s.instructions ? ` · ${s.instructions}` : ''}` : tr('noTool', 'No tool chosen');
    case 'office_edit': return s.instructions;
  }
}

/** Returns a problem description, or null when the step is complete. */
export function stepProblem(s: WorkflowStep, t?: (key: string) => string): string | null {
  const tr = (k: string, d: string) => (t ? t('problem.' + k) : d);
  if (!s.title.trim()) return tr('addTitle', 'Add a title');
  switch (s.type) {
    case 'input': return s.prompt.trim() ? null : tr('addQuestion', 'Add the question to ask');
    case 'retrieve': return s.query.trim() ? null : tr('describeLookFor', 'Describe what to look for');
    case 'llm': return s.prompt.trim() ? null : tr('addInstructions', 'Add instructions');
    case 'grid': return s.columns.length > 0 && s.columns.every(isColumnValid) ? null : tr('completeColumns', 'Complete every column (title and question)');
    case 'checkpoint': return s.instructions.trim() ? null : tr('addReviewer', 'Add reviewer instructions');
    case 'draft': return s.prompt.trim() ? null : tr('describeDraft', 'Describe the document to draft');
    // Phase 8 — F
    case 'branch':
      if (!s.condition.stepId) return tr('chooseDecideStep', 'Choose the step to decide on');
      if (s.condition.mode === 'model' && s.condition.question.trim().length < 3) return tr('addYesNo', 'Add the yes / no question');
      return s.ifTrue.length + s.ifFalse.length ? null : tr('chooseBranchSteps', 'Choose the steps for yes or no');
    case 'file_output': return null;
    case 'deep_analysis': return s.question.trim() ? null : tr('addResearchQuestion', 'Add the question to research');
    case 'connector': return s.connectorId && s.tool ? null : tr('chooseConnector', 'Choose a connector tool');
    case 'office_edit': return s.instructions.trim() ? null : tr('describeEdit', 'Describe the edit');
  }
}

export const emptyDefinition = (): WorkflowDefinition => ({ steps: [], modelTier: 'standard', acceptedFileTypes: [] });

/** Fill in defaults the API may omit so the editor always has complete objects. */
export function normalizeDefinition(d: Partial<WorkflowDefinition> | null | undefined): WorkflowDefinition {
  return {
    steps: (d?.steps ?? []).map((s) => ({ ...s, id: s.id || uid('step') }) as WorkflowStep),
    modelTier: d?.modelTier ?? 'standard',
    acceptedFileTypes: d?.acceptedFileTypes ?? [],
    ...(d?.maxFiles ? { maxFiles: d.maxFiles } : {}),
    ...(d?.retry ? { retry: d.retry } : {}), // Phase 8 — F
  };
}
