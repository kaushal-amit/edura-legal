// Phase 5 (agent S) — storage region routing: the workspace region picks the storage root, falling back to the default.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { describeRegionStorage, getStorage, setStorageRegionResolver } from '../src/storage.js';

describe('storage region routing', () => {
  let base: string;
  let eu: string;
  const saved = { STORAGE_DIR: process.env.STORAGE_DIR, STORAGE_DIR_EU: process.env.STORAGE_DIR_EU, STORAGE_DRIVER: process.env.STORAGE_DRIVER };
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'edura-st-'));
    eu = mkdtempSync(join(tmpdir(), 'edura-st-eu-'));
    Object.assign(process.env, { STORAGE_DIR: base, STORAGE_DIR_EU: eu, STORAGE_DRIVER: 'local' });
  });
  afterEach(() => setStorageRegionResolver(null));
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(base, { recursive: true, force: true });
    rmSync(eu, { recursive: true, force: true });
  });

  it('routes by the workspace in the key; unconfigured regions and no resolver use the default root', async () => {
    const wsEu = randomUUID();
    const wsAu = randomUUID();
    setStorageRegionResolver(async (id) => (id === wsEu ? 'eu' : 'au'));
    const st = getStorage();
    await st.put(`${wsEu}/a.txt.enc`, Buffer.from('eu'));
    await st.put(`${wsAu}/b.txt.enc`, Buffer.from('au'));
    expect(existsSync(join(eu, wsEu, 'a.txt.enc'))).toBe(true);
    expect(existsSync(join(base, wsAu, 'b.txt.enc'))).toBe(true);
    expect((await st.get(`${wsEu}/a.txt.enc`)).toString()).toBe('eu');
    await st.delete(`${wsEu}/a.txt.enc`);
    expect(existsSync(join(eu, wsEu, 'a.txt.enc'))).toBe(false);
    setStorageRegionResolver(null);
    await st.put(`${wsEu}/c.txt.enc`, Buffer.from('default'));
    expect(existsSync(join(base, wsEu, 'c.txt.enc'))).toBe(true);
  });

  it('describes where each region lives', () => {
    expect(describeRegionStorage('eu')).toEqual({ driver: 'local', location: eu, regional: true });
    expect(describeRegionStorage('uk')).toEqual({ driver: 'local', location: base, regional: false });
  });
});
