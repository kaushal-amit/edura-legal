import { createHash } from 'node:crypto';
import type { EvalRubricCriterion } from './types.js';

// Anchored rubrics for the AI judge. Every criterion has a description for each of the five levels, so the
// judge grades against fixed anchors rather than an open scale.

export const ASSIST_RUBRIC: EvalRubricCriterion[] = [
  {
    id: 'accuracy', title: 'Accuracy', question: 'Does the answer state the facts the documents actually support, with no invented terms?',
    anchors: [
      'Wrong or invented on the main point.',
      'Mostly wrong, or one key term is invented.',
      'Partly right: some key facts are missing or hedged.',
      'Right on the main point, with one minor omission.',
      'Every key fact is right and nothing is invented.',
    ],
  },
  {
    id: 'grounding', title: 'Grounding', question: 'Is each factual claim tied to a citation whose passage supports it?',
    anchors: [
      'Claims are uncited or cite passages that do not support them.',
      'Most claims are uncited, or citations are loose.',
      'About half the claims are cited, and the citations are relevant.',
      'Most claims are cited with supporting passages.',
      'Every factual claim is cited to a passage that supports it.',
    ],
  },
];

export const GRID_RUBRIC: EvalRubricCriterion[] = [
  {
    id: 'rationale', title: 'Rationale', question: 'Does the rationale point to the passage that supports the value?',
    anchors: [
      'No rationale, or it contradicts the value.',
      'A rationale that does not refer to the document.',
      'Refers to the document in general terms only.',
      'Names the clause or sentence behind the value.',
      'Quotes or closely paraphrases the exact passage behind the value.',
    ],
  },
];

export const CONTRACT_RUBRIC: EvalRubricCriterion[] = [
  {
    id: 'label_fit', title: 'Label fit', question: 'Does the label (aligned, needs review, deviates, not found) fit the clause against the standard position?',
    anchors: [
      'The label contradicts the clause.',
      'The label is a different category from the one the clause supports.',
      'The label is defensible but misses the main deviation.',
      'The label fits and names the main deviation.',
      'The label fits and the reasoning matches the playbook exactly.',
    ],
  },
  {
    id: 'explanation', title: 'Explanation', question: 'Does the explanation cite the clause it relies on?',
    anchors: [
      'No explanation, or it describes a clause that is not in the contract.',
      'Explanation with no clause reference.',
      'Refers to the contract in general terms.',
      'Names the clause by number or heading.',
      'Quotes the clause and explains the gap to the standard position.',
    ],
  },
];

export const CHRONOLOGY_RUBRIC: EvalRubricCriterion[] = [
  {
    id: 'fidelity', title: 'Fidelity', question: 'Does each fact faithfully describe its source sentence, with the right date?',
    anchors: [
      'Wrong date or a description that the source does not support.',
      'Right date but a description that adds or changes facts.',
      'Right date, description broadly faithful but loose.',
      'Right date and an accurate description.',
      'Right date, precise description, and the source quote supports every word.',
    ],
  },
];

export const RUBRICS = {
  assist: ASSIST_RUBRIC,
  grid: GRID_RUBRIC,
  contract_review: CONTRACT_RUBRIC,
  chronology: CHRONOLOGY_RUBRIC,
} as const;

/** Hash of the rubric text: changing an anchor changes the judge cache key. */
export function rubricVersion(criteria: EvalRubricCriterion[]): string {
  return createHash('sha256').update(JSON.stringify(criteria)).digest('hex').slice(0, 16);
}
