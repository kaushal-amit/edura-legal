import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: ['./src/schema.ts', './src/schema-phase2.ts', './src/schema-phase3.ts', './src/schema-phase4.ts', './src/schema-phase5.ts'],
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://edura:edura@localhost:5433/edura' },
});
