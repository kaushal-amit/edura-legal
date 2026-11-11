import type { Job } from 'bullmq';
import pino from 'pino';
import { contracts, eq, getDb } from '@edura/db';
import { channel, publish, type PrecedentJob } from '@edura/queue';
import { extractPrecedents, recommendPlaybookChanges } from '@edura/ai';

// Phase 4 — Precedent bank (owned by the precedent agent, see docs/05-phase4-contracts.md).
// process(): consumer for the 'precedent' queue (registered in main.ts).
//   extract:   positions of an executed contract go into precedent_positions, then the workspace's playbook
//              recommendations are refreshed. Recommendations are proposals only; nothing is applied here.
//   recommend: refresh the playbook recommendations of one workspace.
// tick(): nothing to do.

const log = pino({ name: 'edura-worker:precedent', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const notifyPublish = (uid: string, row: unknown) => publish(channel.notifications(uid), { type: 'notification', notification: row as Record<string, unknown> });

async function refresh(workspaceId: string): Promise<void> {
  const out = await recommendPlaybookChanges(workspaceId, { publish: notifyPublish });
  log.info({ workspaceId, ...out }, 'playbook recommendations refreshed');
}

export async function process(job: Job<PrecedentJob>): Promise<void> {
  const { action, contractId } = job.data;
  try {
    if (action === 'extract') {
      if (!contractId) throw new Error('extract needs a contractId');
      const [c] = await getDb().select({ workspaceId: contracts.workspaceId, status: contracts.status }).from(contracts).where(eq(contracts.id, contractId));
      if (!c) {
        log.info({ contractId }, 'precedent extract skipped: contract deleted');
        return;
      }
      if (c.status !== 'signed') {
        log.info({ contractId, status: c.status }, 'precedent extract skipped: not executed');
        return;
      }
      const out = await extractPrecedents(contractId);
      log.info(out, 'precedent positions extracted');
      await refresh(c.workspaceId);
    } else if (action === 'recommend') {
      if (!job.data.workspaceId) throw new Error('recommend needs a workspaceId');
      await refresh(job.data.workspaceId);
    }
  } catch (e) {
    log.error({ action, contractId, err: errMsg(e) }, 'precedent job failed');
    throw e;
  }
}

export async function tick(_now: Date): Promise<void> {
  // nothing to do on a schedule
}

