import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { loadEnv } from '@edura/db';
import { createApp } from './app.factory.js';
import { llmProvider } from './common/mappers.js';
import { ai } from './common/lazy.js';
import { registerSecurityHooks } from './security/hooks.js';

async function bootstrap(): Promise<void> {
  loadEnv();
  // Phase 8 — S (Q2): production without a model key refuses to start unless EDURA_ALLOW_MOCK_LLM=true.
  // LLM_PROVIDER=bedrock needs no Anthropic key, but refuses to start without an AWS region (or runtime model ids).
  ai().assertModelConfigured();
  // DLP prompt filter, usage limits, customer-managed keys and region routing (Phase 5 security).
  registerSecurityHooks();
  // Phase 8 — I: vision descriptions of images and charts for in-process ingestion (password-protected uploads).
  ai().registerIngestVision();
  const logger = new Logger('Boot');
  const app = await createApp(); // also syncs the built-in workflows
  const port = Number(process.env.API_PORT ?? 4000);
  await app.listen(port);
  logger.log(`Edura API listening on http://localhost:${port}/api (llm: ${llmProvider()})`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
