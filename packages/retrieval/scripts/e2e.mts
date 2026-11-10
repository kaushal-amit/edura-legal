/**
 * End-to-end smoke test (not part of the build): ingests a sample contract into a throwaway
 * workspace and runs hybridSearch. Requires `docker compose up -d` + migrations, and a built package.
 *   pnpm --filter @edura/retrieval build && node packages/retrieval/scripts/e2e.mts
 */
import { closeDb, eq, getDb, newWrappedDataKey, projects, users, workspaces } from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import {
  deleteFile, getFileChunks, getFileText, hybridSearch, ingestFile, readFileContent, saveUpload,
} from '../dist/index.js';

const SAMPLE = `MASTER SERVICES AGREEMENT

ARTICLE I DEFINITIONS

1.1 "Affiliate" means any entity that directly or indirectly controls, is controlled by, or is under common control with a party.

1.2 "Confidential Information" means all non-public information disclosed by one party to the other, whether oral or written.

ARTICLE VII LIMITATION OF LIABILITY

7.1 Cap. Except for breaches of confidentiality, neither party's aggregate liability shall exceed the fees paid in the twelve (12) months preceding the claim.

7.2 Exclusion. Neither party shall be liable for indirect, consequential, or punitive damages.

ARTICLE XII TERMINATION

12.1 Termination for Convenience. Either party may terminate this Agreement on ninety (90) days' written notice.

12.3 Change of Control. Upon a change of control of the Supplier, the Customer may terminate this Agreement immediately by written notice.

ARTICLE XIV GOVERNING LAW

14.1 This Agreement is governed by the laws of the State of New York, and the parties submit to the exclusive jurisdiction of the courts of New York County.
`;

async function main() {
  const db = getDb();
  const stamp = Date.now();
  const [user] = await db.insert(users).values({ email: `e2e-${stamp}@example.test`, name: 'E2E' }).returning();
  const [ws] = await db.insert(workspaces).values({
    name: 'E2E', settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: newWrappedDataKey(),
  }).returning();
  const [project] = await db.insert(projects).values({ workspaceId: ws.id, ownerId: user.id, name: 'E2E project' }).returning();
  let fileId: string | null = null;
  try {
    const file = await saveUpload({
      workspaceId: ws.id, userId: user.id, projectId: project.id,
      name: 'msa-sample.txt', mimeType: 'text/plain', buffer: Buffer.from(SAMPLE),
    });
    fileId = file.id;
    const round = await readFileContent(file.id);
    if (round.buffer.toString() !== SAMPLE) throw new Error('encryption round-trip mismatch');
    console.log('uploaded', file.id, file.storageKey);

    const statuses: string[] = [];
    const t0 = Date.now();
    await ingestFile(file.id, (s) => statuses.push(s));
    console.log('statuses', statuses.join(' -> '), `(${Date.now() - t0} ms)`);
    await ingestFile(file.id); // idempotent re-ingest
    const chunks = await getFileChunks(file.id);
    console.log('chunks', chunks.length, chunks.map((c) => `#${c.section ?? '-'}`).join(' | '));
    const text = await getFileText(file.id);
    console.log('file_text length', text?.text.length);

    for (const query of ['change of control termination', 'which law governs the agreement', 'liability cap 12 months']) {
      const hits = await hybridSearch({ workspaceId: ws.id, query, projectIds: [project.id], k: 3 });
      console.log(`\nQ: ${query}`);
      for (const h of hits) console.log(`  ${h.score.toFixed(4)} [${h.fileName}] ${h.section} :: ${h.text.slice(0, 80).replace(/\n/g, ' ')}`);
    }
    const none = await hybridSearch({ workspaceId: ws.id, query: 'termination' });
    console.log('\nempty scope ->', none.length, 'results');
  } finally {
    if (fileId) await deleteFile(fileId);
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
    await db.delete(users).where(eq(users.id, user.id));
    await closeDb();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
