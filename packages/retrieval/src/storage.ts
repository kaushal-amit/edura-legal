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
  constructor(private readonly bucket = process.env.S3_BUCKET ?? '') {
    if (!this.bucket) throw new Error('S3_BUCKET is not set');
  }
  private client(): Promise<any> {
    if (!this.clientP) {
      this.clientP = import('@aws-sdk/client-s3').then((m) => {
        const endpoint = process.env.S3_ENDPOINT || undefined;
        const creds = process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY
          ? { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY }
          : undefined;
        return { mod: m, s3: new m.S3Client({
          region: process.env.S3_REGION || 'us-east-1', endpoint, forcePathStyle: !!endpoint, credentials: creds,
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

let storage: Storage | null = null;
/** STORAGE_DRIVER=local|s3 (default local under STORAGE_DIR). */
export function getStorage(): Storage {
  if (storage) return storage;
  loadEnv();
  const driver = (process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase();
  storage = driver === 's3' ? new S3Storage() : new LocalStorage();
  return storage;
}
