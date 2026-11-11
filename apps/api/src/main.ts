import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { loadEnv } from '@edura/db';
import { createApp, upsertSystemWorkflows } from './app.factory.js';
import { usingMockLlm } from './common/mappers.js';
import { registerSecurityHooks } from './security/hooks.js';

async function bootstrap(): Promise<void> {
  loadEnv();
  // DLP prompt filter, usage limits, customer-managed keys and region routing (Phase 5 security).
  registerSecurityHooks();
  const logger = new Logger('Boot');
  const app = await createApp();
  try {
    const n = await upsertSystemWorkflows();
    if (n) logger.log(`system workflows synced (${n})`);
  } catch (err) {
    logger.error(`could not sync system workflows: ${(err as Error).message}`);
  }
  const port = Number(process.env.API_PORT ?? 4000);
  await app.listen(port);
  logger.log(`Edura API listening on http://localhost:${port}/api (llm: ${usingMockLlm() ? 'mock' : 'anthropic'})`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
