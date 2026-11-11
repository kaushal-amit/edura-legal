import { Injectable, NotFoundException } from '@nestjs/common';
import { and, citeChecks, eq, getDb } from '@edura/db';
import { enqueueCiteCheck, type CiteCheckJob } from '@edura/queue';
import {
  CITATOR_AI_NOTE, CITATOR_DEFAULT_CITING_CAP, CITE_FLAGS,
  type CiteCheckDTO, type CiteCheckResult, type CiteCheckSourceKind, type CiteCheckSummaryDTO, type CiteFlag,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import type { AuthContext } from '../common/types.js';

export type CiteCheckRow = typeof citeChecks.$inferSelect;

const resultsOf = (r: CiteCheckRow) => (Array.isArray(r.results) ? r.results : []) as unknown as CiteCheckResult[];

export function toCiteCheckSummary(r: CiteCheckRow): CiteCheckSummaryDTO {
  const results = resultsOf(r);
  const counts = Object.fromEntries(CITE_FLAGS.map((f) => [f, 0])) as Record<CiteFlag, number>;
  for (const x of results) counts[x.flag] = (counts[x.flag] ?? 0) + 1;
  return {
    id: r.id, sourceKind: r.sourceKind as CiteCheckSourceKind, sourceId: r.sourceId, title: r.title, status: r.status,
    counts, total: results.length, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  };
}

export function toCiteCheckDTO(r: CiteCheckRow): CiteCheckDTO {
  const m = (r.metadata ?? {}) as Record<string, unknown>;
  return {
    ...toCiteCheckSummary(r),
    results: resultsOf(r),
    error: r.error,
    tokenConfigured: m.tokenConfigured === true,
    notes: Array.isArray(m.notes) ? (m.notes as unknown[]).map(String) : [],
    citingCap: Number(m.citingCap) || CITATOR_DEFAULT_CITING_CAP,
    aiNote: CITATOR_AI_NOTE,
  };
}

@Injectable()
export class CitatorService {
  /** Queue dispatch (replaced in tests so jobs run in-process instead of on a live worker). */
  dispatch: (job: CiteCheckJob) => Promise<unknown> = (job) => enqueueCiteCheck(job);

  /** Cite checks are personal: only the user who ran one can see it (404 otherwise). */
  async check(auth: AuthContext, id: string): Promise<CiteCheckRow> {
    assertUuid(id, 'Cite check');
    const [row] = await getDb().select().from(citeChecks)
      .where(and(eq(citeChecks.id, id), eq(citeChecks.workspaceId, auth.workspace.id), eq(citeChecks.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Cite check not found');
    return row;
  }
}
