import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile, rename } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { loadEnv } from '@edura/db';

/**
 * Blob storage. Blobs are written already encrypted (see files.ts: per-workspace data key),
 * so drivers only move opaque bytes.
 */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

function assertKey(key: string): void {
  if (!key || key.includes('..') || key.startsWith('/') || key.includes('\\') || key.includes('\0')) {
    throw new Error(`Invalid storage key: ${key}`);
  }
}

/** Repo root = nearest ancestor holding the .env / pnpm-workspace.yaml (so api and worker share paths). */
function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml')) || existsSync(resolve(dir, '.env'))) return dir;
    const up = resolve(dir, '..');
    if (up === dir) break;
    dir = up;
  }
  return process.cwd();
}

export class LocalStorage implements Storage {
  readonly root: string;
  constructor(root?: string) {
    const r = root ?? process.env.STORAGE_DIR ?? './.data/files';
    this.root = isAbsolute(r) ? r : resolve(repoRoot(), r);
  }
  private path(key: string): string {
    assertKey(key);
    const p = resolve(this.root, ...key.split('/'));
    if (!p.startsWith(this.root + sep)) throw new Error(`Invalid storage key: ${key}`);
    return p;
  }
  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, p);
  }
  async get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }
  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

export class S3Storage implements Storage {
  private clientP: Promise<any> | null = null;
  constructor(private readonly bucket = process.env.S3_BUCKET ?? '', private readonly opts: { region?: string; endpoint?: string } = {}) {
    if (!this.bucket) throw new Error('S3_BUCKET is not set');
  }
  private client(): Promise<any> {
    if (!this.clientP) {
      this.clientP = import('@aws-sdk/client-s3').then((m) => {
        const endpoint = this.opts.endpoint || process.env.S3_ENDPOINT || undefined;
        const creds = process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY
          ? { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY }
          : undefined;
        return { mod: m, s3: new m.S3Client({
          region: this.opts.region || process.env.S3_REGION || 'us-east-1', endpoint, forcePathStyle: !!endpoint, credentials: creds,
        }) };
      });
    }
    return this.clientP;
  }
  async put(key: string, data: Buffer): Promise<void> {
    assertKey(key);
    const { mod, s3 } = await this.client();
    await s3.send(new mod.PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: 'application/octet-stream' }));
  }
  async get(key: string): Promise<Buffer> {
    assertKey(key);
    const { mod, s3 } = await this.client();
    const res = await s3.send(new mod.GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body.transformToByteArray());
  }
  async delete(key: string): Promise<void> {
    assertKey(key);
    const { mod, s3 } = await this.client();
    await s3.send(new mod.DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

// ───────────────────────── region routing (Phase 5, data residency) ─────────────────────────

/**
 * Resolves a workspace's region (`us | eu | uk | au`), or null for the default location. Registered by the
 * security module (registerSecurityHooks) in the API and the worker; without it every blob uses the default.
 */
export type StorageRegionResolver = (workspaceId: string) => Promise<string | null>;
let regionResolver: StorageRegionResolver | null = null;
export function setStorageRegionResolver(r: StorageRegionResolver | null): void {
  regionResolver = r;
}

const envFor = (name: string, region: string | null): string | undefined => {
  const specific = region ? process.env[`${name}_${region.toUpperCase()}`]?.trim() : '';
  return specific || undefined;
};

/**
 * Where a region's blobs live. Local driver: STORAGE_DIR_<REGION> (or STORAGE_ROOT_<REGION>) else STORAGE_DIR.
 * S3 driver: S3_BUCKET_<REGION> (with optional S3_REGION_<REGION>, S3_ENDPOINT_<REGION>) else S3_BUCKET.
 * `regional` is false when the region falls back to the default location.
 */
export function describeRegionStorage(region: string | null): { driver: 'local' | 's3'; location: string; regional: boolean } {
  loadEnv();
  const driver = (process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase() === 's3' ? 's3' : 'local';
  if (driver === 's3') {
    const bucket = envFor('S3_BUCKET', region);
    const awsRegion = (region ? envFor('S3_REGION', region) : undefined) ?? process.env.S3_REGION ?? 'us-east-1';
    return { driver, location: `s3://${bucket ?? process.env.S3_BUCKET ?? ''} (${awsRegion})`, regional: !!bucket };
  }
  const dir = envFor('STORAGE_DIR', region) ?? envFor('STORAGE_ROOT', region);
  return { driver, location: new LocalStorage(dir).root, regional: !!dir };
}

const regionStores = new Map<string, Storage>();
/** The storage for a region (cached). Unconfigured regions share the default storage. */
export function storageForRegion(region: string | null): Storage {
  loadEnv();
  const driver = (process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase();
  const key = region && (driver === 's3' ? envFor('S3_BUCKET', region) : envFor('STORAGE_DIR', region) ?? envFor('STORAGE_ROOT', region))
    ? region.toLowerCase() : '';
  const hit = regionStores.get(key);
  if (hit) return hit;
  let st: Storage;
  if (!key) st = driver === 's3' ? new S3Storage() : new LocalStorage();
  else if (driver === 's3') {
    st = new S3Storage(envFor('S3_BUCKET', region)!, {
      region: envFor('S3_REGION', region), endpoint: envFor('S3_ENDPOINT', region),
    });
  } else st = new LocalStorage(envFor('STORAGE_DIR', region) ?? envFor('STORAGE_ROOT', region));
  regionStores.set(key, st);
  return st;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Storage keys are `<workspaceId>/<file>`; each operation is routed to the workspace region's storage.
 * Region changes are only allowed while a workspace has no files, so a blob never moves between regions.
 */
class RegionRoutingStorage implements Storage {
  private async target(key: string): Promise<Storage> {
    const ws = key.split('/')[0] ?? '';
    if (!regionResolver || !UUID_RE.test(ws)) return storageForRegion(null);
    return storageForRegion(await regionResolver(ws));
  }
  async put(key: string, data: Buffer): Promise<void> { return (await this.target(key)).put(key, data); }
  async get(key: string): Promise<Buffer> { return (await this.target(key)).get(key); }
  async delete(key: string): Promise<void> { return (await this.target(key)).delete(key); }
}

let storage: Storage | null = null;
/**
 * STORAGE_DRIVER=local|s3 (default local under STORAGE_DIR). Routed by workspace region when a
 * StorageRegionResolver is registered.
 */
export function getStorage(): Storage {
  if (storage) return storage;
  loadEnv();
  storage = new RegionRoutingStorage();
  return storage;
}
