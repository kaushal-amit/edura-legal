import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Jobs enqueued by tests stay out of a dev worker's queues (same Redis).
    env: { EDURA_QUEUE_PREFIX: 'bull-test', SOURCES_HEALTH_CHECK: 'off' },
    // DB-backed suites take ~1s but can exceed the 5s default on a loaded machine (as the API suite allows 30s).
    testTimeout: 20_000,
  },
});
