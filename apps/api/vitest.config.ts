import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Jobs enqueued by tests stay out of a dev worker's queues (same Redis).
    env: { EDURA_QUEUE_PREFIX: 'bull-test', SOURCES_HEALTH_CHECK: 'off' },
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
