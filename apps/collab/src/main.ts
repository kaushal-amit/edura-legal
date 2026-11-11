/**
 * Edura collaboration server entry point. Env: COLLAB_PORT (4100), SESSION_SECRET (shared with the API),
 * COLLAB_API_URL (http://localhost:<API_PORT>), COLLAB_REAUTH_MS (300000), DATABASE_URL, REDIS_URL, LOG_LEVEL.
 */
import { loadEnv } from '@edura/db';
import pino from 'pino';
import { createCollabServer } from './server.js';

async function main(): Promise<void> {
  loadEnv();
  const logger = pino({ name: 'collab', level: process.env.LOG_LEVEL ?? 'info' });
  const secret = process.env.SESSION_SECRET || process.env.MASTER_KEY_HEX;
  if (!secret) throw new Error('SESSION_SECRET must be set (the same value as the API)');
  const port = Number(process.env.COLLAB_PORT ?? 4100);
  const apiUrl = process.env.COLLAB_API_URL?.trim() || `http://localhost:${process.env.API_PORT ?? 4000}`;
  const collab = createCollabServer({
    port, secret, apiUrl, logger,
    reauthMs: process.env.COLLAB_REAUTH_MS ? Number(process.env.COLLAB_REAUTH_MS) : undefined,
  });
  await collab.listen();
  logger.info({ apiUrl }, `Edura collaboration server on ws://localhost:${port} (health: http://localhost:${port}/health)`);
  const stop = async (signal: string) => {
    logger.info({ signal }, 'shutting down (storing open documents)');
    try { await collab.destroy(); } finally { process.exit(0); }
  };
  process.once('SIGINT', () => void stop('SIGINT'));
  process.once('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
