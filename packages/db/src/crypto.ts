import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { loadEnv } from './env.js';

/**
 * Envelope encryption. Each workspace has a random 32-byte data key (DEK), stored wrapped
 * with the MASTER_KEY_HEX key using AES-256-GCM. Format: iv(12) | tag(16) | ciphertext.
 */
function masterKey(): Buffer {
  loadEnv();
  const hex = process.env.MASTER_KEY_HEX ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('MASTER_KEY_HEX must be 64 hex chars');
  return Buffer.from(hex, 'hex');
}

export function encryptBytes(key: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function decryptBytes(key: Buffer, blob: Buffer): Buffer {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

export function newWrappedDataKey(): Buffer {
  return encryptBytes(masterKey(), randomBytes(32));
}

export function unwrapDataKey(wrapped: Buffer): Buffer {
  return decryptBytes(masterKey(), wrapped);
}
