// Fake key services for customer-managed key tests: HashiCorp Vault Transit and AWS KMS (SigV4-verified).
// Node built-ins only; the signature check recomputes AWS SigV4 independently of the client code.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { sendJson, startFake, type FakeRequest, type FakeServer } from './http.js';


function seal(key: Buffer, plain: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
function open(key: Buffer, blob: Buffer, aad: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  d.setAAD(aad);
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

// ───────────────────────── Vault Transit ─────────────────────────

export interface FakeVault extends FakeServer {
  token: string;
  calls: { op: string; key: string }[];
  createKey(name: string): void;
  rotate(name: string): void;
  deleteKey(name: string): void;
  revokeToken(): void;
  restoreToken(): void;
  /** Answers 503 to everything (unreachable / sealed). */
  setDown(down: boolean): void;
}

export async function startFakeVault(token = 'hvs.fake-root-token'): Promise<FakeVault> {
  const keys = new Map<string, Buffer[]>();
  const calls: { op: string; key: string }[] = [];
  let tokenValid = true;
  let down = false;
  const handler = (req: FakeRequest, res: import('node:http').ServerResponse) => {
    if (down) return sendJson(res, 503, { errors: ['Vault is sealed'] });
    const m = /^\/v1\/([^/]+(?:\/[^/]+)*)\/(encrypt|decrypt|rewrap)\/([^/]+)$/.exec(req.url.pathname);
    if (req.method !== 'POST' || !m) return sendJson(res, 404, { errors: [] });
    if (!tokenValid || req.headers['x-vault-token'] !== token) return sendJson(res, 403, { errors: ['permission denied'] });
    const op = m[2]!;
    const name = decodeURIComponent(m[3]!);
    calls.push({ op, key: name });
    const versions = keys.get(name);
    if (!versions) return sendJson(res, 400, { errors: [`encryption key not found`] });
    const body = req.json<{ plaintext?: string; ciphertext?: string; context?: string }>();
    const aad = Buffer.from(body.context ?? '', 'base64');
    const encrypt = (plain: Buffer) => `vault:v${versions.length}:${seal(versions[versions.length - 1]!, plain, aad).toString('base64')}`;
    const decrypt = (ct: string): Buffer | null => {
      const p = /^vault:v(\d+):(.+)$/.exec(ct ?? '');
      if (!p) return null;
      const k = versions[Number(p[1]) - 1];
      if (!k) return null;
      try { return open(k, Buffer.from(p[2]!, 'base64'), aad); } catch { return null; }
    };
    if (op === 'encrypt') return sendJson(res, 200, { data: { ciphertext: encrypt(Buffer.from(body.plaintext ?? '', 'base64')), key_version: versions.length } });
    const plain = decrypt(body.ciphertext ?? '');
    if (!plain) return sendJson(res, 400, { errors: ['cipher: message authentication failed'] });
    if (op === 'decrypt') return sendJson(res, 200, { data: { plaintext: plain.toString('base64') } });
    return sendJson(res, 200, { data: { ciphertext: encrypt(plain), key_version: versions.length } });
  };
  const srv = await startFake(handler);
  return {
    ...srv, token, calls,
    createKey: (name) => { keys.set(name, [randomBytes(32)]); },
    rotate: (name) => { keys.get(name)?.push(randomBytes(32)); },
    deleteKey: (name) => { keys.delete(name); },
    revokeToken: () => { tokenValid = false; },
    restoreToken: () => { tokenValid = true; },
    setDown: (d) => { down = d; },
  };
}

// ───────────────────────── AWS KMS ─────────────────────────

const sha256Hex = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();

/** Independent SigV4 verification for POST / requests (the only shape KMS uses). */
function verifySigV4(req: FakeRequest, secrets: Map<string, string>, region: string): string | null {
  const auth = String(req.headers.authorization ?? '');
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/kms\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
  if (!m) return 'malformed authorization';
  const [, akid, day, reg, signedHeaders, sig] = m;
  const secret = secrets.get(akid!);
  if (!secret) return 'unknown access key';
  if (reg !== region) return 'wrong region';
  const amzDate = String(req.headers['x-amz-date'] ?? '');
  if (!amzDate.startsWith(day!)) return 'date mismatch';
  const names = signedHeaders!.split(';');
  for (const required of ['host', 'x-amz-date', 'x-amz-target', 'content-type']) if (!names.includes(required)) return `unsigned ${required}`;
  const canonHeaders = names.map((n) => `${n}:${String(req.headers[n] ?? '').trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonical = ['POST', req.url.pathname || '/', '', canonHeaders, signedHeaders, sha256Hex(req.body)].join('\n');
  const scope = `${day}/${reg}/kms/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + secret, day!), reg!), 'kms'), 'aws4_request');
  const expected = createHmac('sha256', kSigning).update(toSign).digest('hex');
  return expected === sig ? null : 'signature mismatch';
}

export interface FakeKms extends FakeServer {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  calls: string[];
  createKey(id: string): string;
  disableKey(id: string): void;
  enableKey(id: string): void;
  rotate(id: string): void;
}

export async function startFakeKms(region = 'eu-west-1'): Promise<FakeKms> {
  const accessKeyId = 'AKIAFAKEEDURA0000001';
  const secretAccessKey = 'fake/secret/' + randomBytes(8).toString('hex');
  const secrets = new Map([[accessKeyId, secretAccessKey]]);
  const keys = new Map<string, { versions: Buffer[]; enabled: boolean }>();
  const calls: string[] = [];
  const err = (res: import('node:http').ServerResponse, status: number, type: string, message: string) => sendJson(res, status, { __type: type, message });
  const handler = (req: FakeRequest, res: import('node:http').ServerResponse) => {
    const target = String(req.headers['x-amz-target'] ?? '').replace('TrentService.', '');
    const bad = verifySigV4(req, secrets, region);
    if (bad) return err(res, 400, 'InvalidSignatureException', bad);
    calls.push(target);
    const body = req.json<Record<string, unknown>>();
    const ctxOf = (c: unknown) => Buffer.from(JSON.stringify(c ?? {}));
    const keyFor = (id: unknown) => keys.get(String(id ?? '').replace(/^arn:aws:kms:[^:]+:\d+:key\//, ''));
    // Ciphertext blob: keyId \0 version \0 sealed
    const encrypt = (id: string, plain: Buffer, ctx: unknown) => {
      const k = keys.get(id)!;
      return Buffer.concat([Buffer.from(`${id}\u0000${k.versions.length}\u0000`), seal(k.versions[k.versions.length - 1]!, plain, ctxOf(ctx))]).toString('base64');
    };
    const decrypt = (blob: string, ctx: unknown): { id: string; plain: Buffer } | 'disabled' | null => {
      const b = Buffer.from(blob, 'base64');
      const i1 = b.indexOf(0);
      const i2 = b.indexOf(0, i1 + 1);
      if (i1 < 0 || i2 < 0) return null;
      const id = b.subarray(0, i1).toString();
      const k = keys.get(id);
      if (!k) return null;
      if (!k.enabled) return 'disabled';
      try { return { id, plain: open(k.versions[Number(b.subarray(i1 + 1, i2).toString()) - 1]!, b.subarray(i2 + 1), ctxOf(ctx)) }; } catch { return null; }
    };
    if (target === 'Encrypt') {
      const k = keyFor(body.KeyId);
      if (!k) return err(res, 400, 'NotFoundException', 'Key not found');
      if (!k.enabled) return err(res, 400, 'DisabledException', 'Key is disabled');
      const id = String(body.KeyId).replace(/^arn:aws:kms:[^:]+:\d+:key\//, '');
      return sendJson(res, 200, { CiphertextBlob: encrypt(id, Buffer.from(String(body.Plaintext), 'base64'), body.EncryptionContext), KeyId: id });
    }
    if (target === 'Decrypt' || target === 'ReEncrypt') {
      const r = decrypt(String(body.CiphertextBlob ?? ''), target === 'Decrypt' ? body.EncryptionContext : body.SourceEncryptionContext);
      if (r === 'disabled') return err(res, 400, 'DisabledException', 'Key is disabled');
      if (!r) return err(res, 400, 'InvalidCiphertextException', '');
      if (target === 'Decrypt') return sendJson(res, 200, { Plaintext: r.plain.toString('base64'), KeyId: r.id });
      const destId = String(body.DestinationKeyId ?? r.id).replace(/^arn:aws:kms:[^:]+:\d+:key\//, '');
      if (!keys.get(destId)?.enabled) return err(res, 400, 'DisabledException', 'Destination key is disabled');
      return sendJson(res, 200, { CiphertextBlob: encrypt(destId, r.plain, body.DestinationEncryptionContext), KeyId: destId, SourceKeyId: r.id });
    }
    return err(res, 400, 'UnknownOperationException', target);
  };
  const srv = await startFake(handler);
  return {
    ...srv, region, accessKeyId, secretAccessKey, calls,
    createKey: (id) => { keys.set(id, { versions: [randomBytes(32)], enabled: true }); return `arn:aws:kms:${region}:111122223333:key/${id}`; },
    disableKey: (id) => { const k = keys.get(id); if (k) k.enabled = false; },
    enableKey: (id) => { const k = keys.get(id); if (k) k.enabled = true; },
    rotate: (id) => { keys.get(id)?.versions.push(randomBytes(32)); },
  };
}
