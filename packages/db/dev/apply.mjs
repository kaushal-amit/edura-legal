#!/usr/bin/env node
// Phase 7 dev helper: applies an idempotent SQL file from this folder to the dev database (DATABASE_URL from .env).
//   node packages/db/dev/apply.mjs phase8-b.sql
// Only for local development while agents build in parallel; the lead turns the schema files into a real migration.
import { readFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const db = require('../dist/index.js');
const name = basename(process.argv[2] ?? '');
if (!/^phase(7|8|11|13|14)-[a-z0-9]+\.sql$/.test(name)) { console.error('usage: apply.mjs phase13-<agent>.sql'); process.exit(2); }
db.loadEnv();
const sqlText = readFileSync(join(here, name), 'utf8');
await db.getDb().execute(db.sql.raw(sqlText));
await db.closeDb();
console.log(`applied ${name}`);
