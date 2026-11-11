import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONTRACT_PLAYBOOK_TEMPLATES } from '../src/contracts/templates.js';

// DB-backed precedent flow: positions of executed contracts, recommendations after three deals, and idempotence.
// Skipped when Postgres is not reachable. Each run uses its own workspace.
const db = await import('@edura/db');

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from precedent_positions limit 1`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const hasDb = await dbReachable();

const msa = CONTRACT_PLAYBOOK_TEMPLATES.find((t) => t.name === 'SaaS MSA (customer)')!;
const LIABILITY_TEXT = 'The Supplier\'s aggregate liability shall not exceed the fees paid or payable in the 12 months before the claim.';

describe.skipIf(!hasDb)('precedent bank (DB)', () => {
  let workspaceId: string; let userId: string; let playbookId: string; let fileId: string;
  const contractIds: string[] = [];
  let liabilityRuleId: string;

  beforeAll(async () => {
    const llm = await import('../src/llm/index.js');
    llm.setLLMForTesting(new llm.MockProvider());
    llm.setUsageSinkForTesting(async () => undefined);
    const { DEFAULT_WORKSPACE_SETTINGS } = await import('@edura/shared');
    const d = db.getDb();
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const [u] = await d.insert(db.users).values({ email: `precedent-${stamp}@ai-test.edura.test`, name: 'Precedent Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Precedent AI ${stamp}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
    const retrieval = await import('@edura/retrieval');
    const f = await retrieval.saveUpload({ workspaceId, userId, name: 'executed-msa.txt', mimeType: 'text/plain', buffer: Buffer.from(LIABILITY_TEXT) });
    fileId = f.id;
    const [pb] = await d.insert(db.playbooks).values({ workspaceId, ownerId: userId, name: msa.name, contractType: 'MSA', published: true }).returning();
    playbookId = pb!.id;
    const rules = await d.insert(db.playbookRules).values(msa.rules.map((r, i) => ({ playbookId, ordinal: i, ...r }))).returning();
    liabilityRuleId = rules.find((r) => r.title === 'Limitation of liability')!.id;
  }, 120_000);

  afterAll(async () => {
    const llm = await import('../src/llm/index.js');
    llm.setLLMForTesting(null);
    llm.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* not opened */ }
  });

  /** A signed contract with one done liability finding (label as given) and an executed date days ago. */
  async function executedContract(title: string, label: 'needs_review' | 'deviates' | 'aligned', daysAgo: number): Promise<string> {
    const d = db.getDb();
    const executedAt = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
    const [c] = await d.insert(db.contracts).values({
      workspaceId, ownerId: userId, fileId, playbookId, title, counterparty: `Counterparty ${title}`, status: 'signed',
      metadata: { executedAt },
    }).returning();
    const [v] = await d.insert(db.contractVersions).values({ contractId: c!.id, fileId, versionNumber: 1, createdBy: userId }).returning();
    await d.insert(db.contractFindings).values({
      contractId: c!.id, versionId: v!.id, ruleId: liabilityRuleId, ruleTitle: 'Limitation of liability', label, status: 'done',
      clauseText: LIABILITY_TEXT, explanation: 'Test finding.', citations: [], metadata: { severity: 'high', ordinal: 1 },
    });
    contractIds.push(c!.id);
    return c!.id;
  }

  it('extracts one position per reviewed clause, with the value and the label, and is idempotent', async () => {
    const ai = await import('../src/modules/precedent.js');
    const id = await executedContract('Deal A', 'needs_review', 20);
    const first = await ai.extractPrecedents(id);
    expect(first).toMatchObject({ positions: 1, contractId: id });
    const again = await ai.extractPrecedents(id);
    expect(again.positions).toBe(1);
    const rows = await db.getDb().select().from(db.precedentPositions).where(db.eq(db.precedentPositions.contractId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ topic: 'liability_cap', playbookRuleId: liabilityRuleId, normalized: { capMonths: 12 } });
    expect(rows[0]!.positionSummary).toBe('Limitation of liability: 12 months of fees');
    expect(rows[0]!.metadata).toMatchObject({ valueKey: 'cap:12', label: 'needs_review', contractTitle: 'Deal A' });
  });

  it('proposes a playbook fallback once three deals in 12 months were flagged, and never proposes it twice', async () => {
    const ai = await import('../src/modules/precedent.js');
    await executedContract('Deal B', 'needs_review', 60);
    await executedContract('Deal C', 'needs_review', 120);
    for (const id of contractIds) await ai.extractPrecedents(id);
    const first = await ai.recommendPlaybookChanges(workspaceId);
    expect(first.created).toBe(1);
    const recs = await db.getDb().select().from(db.playbookRecommendations).where(db.eq(db.playbookRecommendations.workspaceId, workspaceId));
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ playbookId, ruleId: liabilityRuleId, kind: 'add_fallback', status: 'open' });
    expect(recs[0]!.proposal).toMatch(/capped at 12 months of fees/);
    expect(recs[0]!.evidence).toHaveLength(3);
    const again = await ai.recommendPlaybookChanges(workspaceId);
    expect(again).toMatchObject({ created: 0, refreshed: 1 });

    // A dismissed proposal is not proposed again.
    await db.getDb().update(db.playbookRecommendations).set({ status: 'dismissed' }).where(db.eq(db.playbookRecommendations.id, recs[0]!.id));
    const after = await ai.recommendPlaybookChanges(workspaceId);
    expect(after).toMatchObject({ created: 0, refreshed: 0 });
    const owner = await db.getDb().select().from(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
    expect(owner.some((n) => n.kind === 'precedent.recommendation' && n.userId === userId)).toBe(true);
  });

  it('createContractFromFile writes the contract and version 1 together', async () => {
    const ai = await import('../src/modules/contracts.js');
    const c = await ai.createContractFromFile({
      workspaceId, ownerId: userId, fileId, playbookId, title: 'Created from a file', createdBy: userId,
      metadata: { source: 'test' }, versionNote: 'Test note',
    });
    expect(c).toMatchObject({ workspaceId, title: 'Created from a file', status: 'intake', playbookId, metadata: { source: 'test' } });
    const versions = await db.getDb().select().from(db.contractVersions).where(db.eq(db.contractVersions.contractId, c.id));
    expect(versions).toMatchObject([{ versionNumber: 1, note: 'Test note', fileId }]);
  });
});
