'use client';
import { FileSearch, Hand, PenLine, Sparkles, Table2, TextCursorInput, type LucideIcon } from 'lucide-react';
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
  }
}

/** One-line description of what a step does, for outlines. */
export function stepSummary(s: WorkflowStep): string {
  switch (s.type) {
    case 'input': return s.prompt || (s.accept === 'files' ? 'Asks for documents' : 'Asks for text');
    case 'retrieve': return s.query || 'Searches for relevant material';
    case 'llm': return s.prompt;
    case 'grid': return s.columns.map((c) => c.title).filter(Boolean).join(' · ') || 'No columns yet';
    case 'checkpoint': return s.instructions;
    case 'draft': return s.prompt;
  }
}

/** Returns a problem description, or null when the step is complete. */
export function stepProblem(s: WorkflowStep): string | null {
  if (!s.title.trim()) return 'Add a title';
  switch (s.type) {
    case 'input': return s.prompt.trim() ? null : 'Add the question to ask';
    case 'retrieve': return s.query.trim() ? null : 'Describe what to look for';
    case 'llm': return s.prompt.trim() ? null : 'Add instructions';
    case 'grid': return s.columns.length > 0 && s.columns.every(isColumnValid) ? null : 'Complete every column (title and question)';
    case 'checkpoint': return s.instructions.trim() ? null : 'Add reviewer instructions';
    case 'draft': return s.prompt.trim() ? null : 'Describe the document to draft';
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
  };
}
