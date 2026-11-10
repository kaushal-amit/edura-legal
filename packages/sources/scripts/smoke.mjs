// Optional live smoke test against the real public endpoints.
// Usage: pnpm --filter @edura/sources build && node packages/sources/scripts/smoke.mjs "change of control"
import { createRequire } from 'node:module';
const { listSources } = createRequire(import.meta.url)('../dist/index.js');

const query = process.argv[2] ?? 'personal data processing';
for (const s of listSources()) {
  const t0 = Date.now();
  if (!s.configured()) { console.log(`- ${s.id}: not configured (skipped)`); continue; }
  const res = await s.search(query, { limit: 3 });
  console.log(`- ${s.id}: ${res.length} results in ${Date.now() - t0}ms`);
  for (const r of res) console.log(`    ${r.title.slice(0, 100)}\n      ${r.url}\n      ${r.text.slice(0, 160).replace(/\n/g, ' ')}`);
}
