import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { resolve } from 'node:path';
import { loadEnv } from './env.js';

async function main() {
  loadEnv();
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  await sql`CREATE EXTENSION IF NOT EXISTS vector`;
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`;
  await migrate(drizzle(sql), { migrationsFolder: resolve(__dirname, '../drizzle') });
  await sql.end();
  console.log('migrations applied');
}
main().catch((e) => { console.error(e); process.exit(1); });
