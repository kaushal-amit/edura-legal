import type { EvalFeatureValue, EvalRubricCriterionDTO } from '@edura/shared';

/** A document seeded into a throwaway project before a case runs. Text only, kept small. */
export interface EvalFixture { name: string; text: string }

export interface EvalRubricCriterion {
  id: string;
  title: string;
  question: string;
  /** Anchored descriptions for levels 1 (worst) to 5 (best). */
  anchors: [string, string, string, string, string];
}

export interface EvalCaseDef {
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
  rubric: EvalRubricCriterion[];
  fixtures: EvalFixture[];
}

export interface EvalSetDef {
  slug: string;
  feature: EvalFeatureValue;
  name: string;
  description: string;
  /** Bump when cases or fixtures change: the built-in set is re-seeded when this differs. */
  version: number;
  cases: EvalCaseDef[];
}

/** One metric value: a 0..1 fraction, or null when the case has nothing to measure. */
export type MetricMap = Record<string, number | null>;

export interface CaseOutcome {
  /** What the feature produced, stored as eval_results.output. */
  output: Record<string, unknown>;
  metrics: MetricMap;
  /** Name of the metric that decides pass/fail and the headline number. */
  primaryMetric: string;
  /** Plain text the judge reads (the answer, the values, the labels). */
  judgeText: string;
  /** The feature raised an error. */
  error: string | null;
  /** Extra checks that must hold for a pass, e.g. exact quotes. */
  hardFailures: string[];
}

export function rubricDTO(criteria: EvalRubricCriterion[]): EvalRubricCriterionDTO[] {
  return criteria.map((c) => ({
    id: c.id,
    title: c.title,
    question: c.question,
    levels: c.anchors.map((anchor, i) => ({ level: i + 1, anchor })),
  }));
}
