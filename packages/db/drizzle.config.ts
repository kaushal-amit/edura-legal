import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: ['./src/schema.ts', './src/schema-phase2.ts', './src/schema-phase3.ts', './src/schema-phase4.ts', './src/schema-phase5.ts', './src/schema-phase6.ts', './src/schema-phase7-a.ts', './src/schema-phase7-b.ts', './src/schema-phase7-c.ts', './src/schema-phase7-d.ts', './src/schema-phase7-f.ts', './src/schema-phase7-g.ts', './src/schema-phase8-f.ts', './src/schema-phase8-g.ts', './src/schema-phase8-h.ts', './src/schema-phase8-m.ts', './src/schema-phase8-p.ts', './src/schema-phase8-s.ts'],
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://edura:edura@localhost:5433/edura' },
});
