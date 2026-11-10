import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';
import { loadEnv } from './env.js';

export type Db = PostgresJsDatabase<typeof schema>;
let _db: Db | null = null;
let _sql: postgres.Sql | null = null;

export function getDb(): Db {
  if (_db) return _db;
  loadEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  _sql = postgres(url, { max: Number(process.env.DB_POOL_MAX ?? 10) });
  _db = drizzle(_sql, { schema });
  return _db;
}

export async function closeDb(): Promise<void> {
  await _sql?.end({ timeout: 5 });
  _db = null; _sql = null;
}
