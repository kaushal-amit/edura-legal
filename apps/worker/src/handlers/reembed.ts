import type { Job } from 'bullmq';
import { enqueueReembed, type ReembedJob } from '@edura/queue';
import { readyFileIds, reembedFile } from '@edura/retrieval';

// Phase 6 — Multilingual (agent M). process(): consumer for the 'reembed' queue (registered in main.ts).
//   file      — re-embed one file's chunks with job.data.model and record chunks.embeddingModel (and language).
//   workspace — queue a `file` job for every ready file of the workspace (opt-in, started from Settings).
// Search compares only vectors of the active model, so a partial run never mixes models.

export async function process(job: Job<ReembedJob>): Promise<void> {
  const { action, workspaceId, fileId, model } = job.data;
  if (action === 'file') {
    if (!fileId) throw new Error('reembed file job without fileId');
    await reembedFile(fileId, model);
    return;
  }
  // workspace: fan out one file job per ready file. Each file job retries on its own.
  const ids = await readyFileIds(workspaceId);
  for (const id of ids) {
    await enqueueReembed({ action: 'file', workspaceId, fileId: id, model });
  }
}

/** Nothing periodic: re-embedding is started by a job from Settings, never on a timer. */
export async function tick(now: Date): Promise<void> {
  void now;
}
