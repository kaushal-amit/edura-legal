// Compares the dev database's columns with the Drizzle schema for every table (catches hand-written dev SQL drift).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const db = require('../dist/index.js');
const { getTableConfig, PgTable } = require('drizzle-orm/pg-core');
db.loadEnv();
const rows = (await db.getDb().execute(db.sql`select table_name t, column_name c, data_type d, is_nullable n from information_schema.columns where table_schema='public'`));
const live = new Map();
for (const r of rows.rows ?? rows) { if (!live.has(r.t)) live.set(r.t, new Map()); live.get(r.t).set(r.c, r); }
let problems = 0;
for (const v of Object.values(db)) {
  if (!(v instanceof PgTable)) continue;
  const cfg = getTableConfig(v);
  const cols = live.get(cfg.name);
  if (!cols) { console.log(`missing table ${cfg.name}`); problems++; continue; }
  for (const c of cfg.columns) {
    const l = cols.get(c.name);
    if (!l) { console.log(`missing column ${cfg.name}.${c.name}`); problems++; continue; }
    if ((l.n === 'NO') !== c.notNull) { console.log(`nullability ${cfg.name}.${c.name}: db ${l.n === 'NO' ? 'not null' : 'null'}, schema ${c.notNull ? 'not null' : 'null'}`); problems++; }
  }
  for (const name of cols.keys()) if (!cfg.columns.some((c) => c.name === name)) { console.log(`extra column in db ${cfg.name}.${name}`); problems++; }
}
console.log(`drift check: ${problems} problem(s)`);
await db.closeDb();
