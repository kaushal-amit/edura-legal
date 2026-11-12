import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Jobs enqueued by tests stay out of a dev worker's queues (same Redis).
    // Phase 8 — S: the suites sign up and sign in many people from 127.0.0.1; sign-in rate limits and lockout are off here
    // (security-p8.e2e.test.ts switches them on for itself), and new password hashes use the minimum bcrypt cost.
    env: { EDURA_QUEUE_PREFIX: 'bull-test', SOURCES_HEALTH_CHECK: 'off', AUTH_RATE_LIMIT: 'off', BCRYPT_COST: '10' },
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
