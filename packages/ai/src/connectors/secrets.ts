import { decryptBytes, encryptBytes } from '@edura/db';
import { workspaceDataKey } from '@edura/retrieval';

/** Encrypt a connector Authorization value with the workspace data key (AES-256-GCM). */
export async function encryptConnectorAuth(workspaceId: string, value: string): Promise<Buffer> {
  return encryptBytes(await workspaceDataKey(workspaceId), Buffer.from(value, 'utf8'));
}

/** Decrypt a stored connector Authorization value. Returns null when nothing is stored. */
export async function decryptConnectorAuth(workspaceId: string, blob: Buffer | Uint8Array | null | undefined): Promise<string | null> {
  if (!blob || !blob.length) return null;
  return decryptBytes(await workspaceDataKey(workspaceId), Buffer.from(blob)).toString('utf8');
}
