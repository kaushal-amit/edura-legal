import type { EvalSetDef } from '../types.js';
import { ASSIST_BASIC } from './assist.js';
import { CHRONOLOGY_FACTS_BASIC } from './chronology.js';
import { CONTRACT_REVIEW_BASIC } from './contracts.js';
import { GRID_EXTRACTION_BASIC } from './grid.js';

/** Built-in golden sets, defined in code and upserted into eval_sets / eval_cases (workspaceId null) on first use. */
export const BUILT_IN_SETS: EvalSetDef[] = [ASSIST_BASIC, GRID_EXTRACTION_BASIC, CONTRACT_REVIEW_BASIC, CHRONOLOGY_FACTS_BASIC];

export function builtInSet(slug: string): EvalSetDef | undefined {
  return BUILT_IN_SETS.find((s) => s.slug === slug);
}

export { ASSIST_BASIC, GRID_EXTRACTION_BASIC, CONTRACT_REVIEW_BASIC, CHRONOLOGY_FACTS_BASIC };
