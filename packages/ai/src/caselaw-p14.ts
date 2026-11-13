/**
 * Phase 14 — P3: a workspace's case-law connection (its own CourtListener token, encrypted with the workspace
 * data key, falling back to the server-wide COURTLISTENER_TOKEN), and the source texts proposition checks use.
 * The token never leaves the server: the API returns only its last four characters.
 */
import { and, eq, getDb, users, workspaceSourceCredentials } from '@edura/db';
import type { CaseLawConnectionDTO, CaseLawTestResultDTO } from '@edura/shared';
import {
  fetchEurLexJudgment, fetchFindCaseLawJudgment, instanceCourtListenerToken, testCourtListenerToken, withCaseLawScope,
} from '@edura/sources';
import { decryptConnectorAuth, encryptConnectorAuth } from './connectors/secrets.js';
import type { CitatorClient } from './citator/check.js';
import type { PropositionSourceProvider } from './citator/coverage-p14.js';

const SOURCE = 'courtlistener';

async function row(workspaceId: string) {
  const [r] = await getDb().select({ c: workspaceSourceCredentials, by: users.name })
    .from(workspaceSourceCredentials)
    .leftJoin(users, eq(users.id, workspaceSourceCredentials.updatedBy))
    .where(and(eq(workspaceSourceCredentials.workspaceId, workspaceId), eq(workspaceSourceCredentials.sourceId, SOURCE)));
  return r ?? null;
}

/** The workspace's own token ('' when none is stored or it cannot be decrypted). */
export async function workspaceCourtListenerToken(workspaceId: string): Promise<string> {
  const r = await row(workspaceId).catch(() => null);
  if (!r) return '';
  return (await decryptConnectorAuth(workspaceId, r.c.secretEnc).catch(() => null)) ?? '';
}

/** The token to use for a workspace: its own, else the server's. */
export async function effectiveCourtListenerToken(workspaceId: string): Promise<string> {
  return (await workspaceCourtListenerToken(workspaceId)) || instanceCourtListenerToken();
}

/** Run `fn` with the workspace's case-law connection in scope (CourtListener clients created inside use it). */
export async function withWorkspaceCaseLaw<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const token = await effectiveCourtListenerToken(workspaceId);
  return withCaseLawScope({ courtListenerToken: token }, fn);
}

export async function caseLawConnection(workspaceId: string): Promise<CaseLawConnectionDTO> {
  const r = await row(workspaceId);
  const instance = !!instanceCourtListenerToken();
  return {
    sourceId: 'courtlistener',
    configured: !!r || instance,
    origin: r ? 'workspace' : instance ? 'instance' : 'none',
    hint: r?.c.hint ? `…${r.c.hint}` : null,
    status: r?.c.status ?? 'untested',
    lastTestedAt: r?.c.lastTestedAt?.toISOString() ?? null,
    lastTestMessage: r?.c.lastTestMessage ?? null,
    updatedAt: r?.c.updatedAt.toISOString() ?? null,
    updatedByName: r?.by ?? null,
  };
}

/** Store (or replace) the workspace token. It is tested first; a rejected token is still saved, marked failed. */
export async function setCaseLawToken(workspaceId: string, userId: string, token: string, test = testCourtListenerToken): Promise<{ connection: CaseLawConnectionDTO; test: CaseLawTestResultDTO }> {
  const t = token.trim();
  const outcome = await test(t);
  const now = new Date();
  const values = {
    secretEnc: await encryptConnectorAuth(workspaceId, t), hint: t.slice(-4), status: outcome.ok ? 'ok' as const : 'failed' as const,
    lastTestedAt: now, lastTestMessage: outcome.message, updatedBy: userId, updatedAt: now,
  };
  await getDb().insert(workspaceSourceCredentials).values({ workspaceId, sourceId: SOURCE, ...values })
    .onConflictDoUpdate({ target: [workspaceSourceCredentials.workspaceId, workspaceSourceCredentials.sourceId], set: values });
  return { connection: await caseLawConnection(workspaceId), test: { ...outcome, testedAt: now.toISOString() } };
}

export async function clearCaseLawToken(workspaceId: string): Promise<CaseLawConnectionDTO> {
  await getDb().delete(workspaceSourceCredentials)
    .where(and(eq(workspaceSourceCredentials.workspaceId, workspaceId), eq(workspaceSourceCredentials.sourceId, SOURCE)));
  return caseLawConnection(workspaceId);
}

/** Test a candidate token, or the stored / server connection (the stored row records the outcome). */
export async function testCaseLaw(workspaceId: string, candidate?: string, test = testCourtListenerToken): Promise<CaseLawTestResultDTO> {
  const testedAt = new Date();
  if (candidate) return { ...(await test(candidate)), testedAt: testedAt.toISOString() };
  const own = await workspaceCourtListenerToken(workspaceId);
  const outcome = await test(own || instanceCourtListenerToken());
  if (own) {
    await getDb().update(workspaceSourceCredentials)
      .set({ status: outcome.ok ? 'ok' : 'failed', lastTestedAt: testedAt, lastTestMessage: outcome.message })
      .where(and(eq(workspaceSourceCredentials.workspaceId, workspaceId), eq(workspaceSourceCredentials.sourceId, SOURCE)));
  }
  return { ...outcome, testedAt: testedAt.toISOString() };
}

/** Public source texts for proposition checks: the CourtListener opinion, Find Case Law (UK), EUR-Lex (EU). */
export function publicPropositionSources(client: CitatorClient | null): PropositionSourceProvider {
  return {
    courtListenerOpinion: client?.configured
      ? async (opinionId, caseName) => {
        const op = await client.opinion(Number(opinionId));
        return op.text ? { kind: 'courtlistener', title: caseName, url: op.url, text: op.text } : null;
      }
      : undefined,
    ukJudgment: async (neutral) => {
      const j = await fetchFindCaseLawJudgment(neutral);
      return j ? { kind: 'find_case_law', title: j.title, url: j.url, text: j.text } : null;
    },
    euJudgment: async (ref) => {
      const j = await fetchEurLexJudgment(ref);
      return j ? { kind: 'eurlex', title: j.title, url: j.url, text: j.text } : null;
    },
  };
}
