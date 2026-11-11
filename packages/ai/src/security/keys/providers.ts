// Phase 5 — customer-managed key providers: wrap / unwrap / re-wrap the workspace data key at the customer's KMS.
import { assertEndpoint, describeHttpError, httpRequest, type HttpResult } from '../common.js';
import { signV4 } from './sigv4.js';

/** Settings stored (sealed with the master key) in workspace_keys.config_enc. */
export interface VaultTransitSettings { provider: 'vault_transit'; address: string; token: string; keyName: string; mount?: string; namespace?: string }
export interface AwsKmsSettings { provider: 'aws_kms'; region: string; keyId: string; accessKeyId: string; secretAccessKey: string; sessionToken?: string; endpoint?: string }
export type ExternalKeySettings = VaultTransitSettings | AwsKmsSettings;

/**
 * A failure at the key provider. `revoked` = the provider answered and refused (key disabled/deleted, access
 * removed, policy denies) — the data stays unreadable until the customer restores access. Otherwise the
 * provider could not be reached or misbehaved (`error`).
 */
export class KeyProviderError extends Error {
  constructor(message: string, readonly revoked: boolean) { super(message); this.name = 'KeyProviderError'; }
}

export interface KeyProvider {
  readonly name: 'vault_transit' | 'aws_kms';
  /** Key name / ARN. */
  readonly keyRef: string;
  wrap(plain: Buffer, context: string): Promise<string>;
  unwrap(wrapped: string, context: string): Promise<Buffer>;
  /** Re-wraps under the newest key version without exposing the data key where the provider supports it. */
  rewrap(wrapped: string, context: string): Promise<string>;
  /** Non-secret details for display. */
  describe(): Record<string, string>;
}

// ───────────────────────── Vault Transit ─────────────────────────

export class VaultTransitProvider implements KeyProvider {
  readonly name = 'vault_transit' as const;
  constructor(private readonly s: VaultTransitSettings) { assertEndpoint(s.address, 'Vault address'); }
  get keyRef(): string { return this.s.keyName; }

  private url(op: 'encrypt' | 'decrypt' | 'rewrap'): string {
    const mount = (this.s.mount || 'transit').replace(/^\/+|\/+$/g, '');
    return `${this.s.address.replace(/\/+$/, '')}/v1/${mount}/${op}/${encodeURIComponent(this.s.keyName)}`;
  }

  private async call(op: 'encrypt' | 'decrypt' | 'rewrap', body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Vault-Token': this.s.token };
    if (this.s.namespace) headers['X-Vault-Namespace'] = this.s.namespace;
    const r = await httpRequest(this.url(op), { method: 'POST', headers, body: JSON.stringify(body) }).catch((e: Error) => { throw new KeyProviderError(`Vault ${op}: ${e.message}`, false); });
    if (r.status >= 200 && r.status < 300) {
      const data = (r.json as { data?: Record<string, unknown> } | null)?.data;
      if (!data) throw new KeyProviderError(`Vault ${op}: unexpected response`, false);
      return data;
    }
    throw new KeyProviderError(`Vault ${op} refused: ${describeHttpError(r)}`, vaultRevoked(r));
  }

  async wrap(plain: Buffer, context: string): Promise<string> {
    const d = await this.call('encrypt', { plaintext: plain.toString('base64'), context: Buffer.from(context).toString('base64') });
    if (typeof d.ciphertext !== 'string') throw new KeyProviderError('Vault encrypt: no ciphertext', false);
    return d.ciphertext;
  }
  async unwrap(wrapped: string, context: string): Promise<Buffer> {
    const d = await this.call('decrypt', { ciphertext: wrapped, context: Buffer.from(context).toString('base64') });
    if (typeof d.plaintext !== 'string') throw new KeyProviderError('Vault decrypt: no plaintext', false);
    return Buffer.from(d.plaintext, 'base64');
  }
  async rewrap(wrapped: string, context: string): Promise<string> {
    const d = await this.call('rewrap', { ciphertext: wrapped, context: Buffer.from(context).toString('base64') });
    if (typeof d.ciphertext !== 'string') throw new KeyProviderError('Vault rewrap: no ciphertext', false);
    return d.ciphertext;
  }
  describe(): Record<string, string> {
    return { address: this.s.address, mount: this.s.mount || 'transit', key: this.s.keyName, ...(this.s.namespace ? { namespace: this.s.namespace } : {}) };
  }
}

/** 400 (key not found / deleted / version disallowed), 403 (token revoked or policy) and 404 mean "refused". */
function vaultRevoked(r: HttpResult): boolean {
  return r.status === 400 || r.status === 403 || r.status === 404;
}

// ───────────────────────── AWS KMS (SigV4 over fetch) ─────────────────────────

const KMS_REVOKED = new Set([
  'DisabledException', 'KMSInvalidStateException', 'AccessDeniedException', 'NotFoundException', 'InvalidCiphertextException',
  'IncorrectKeyException', 'KeyUnavailableException', 'UnrecognizedClientException', 'InvalidKeyUsageException',
]);

export class AwsKmsProvider implements KeyProvider {
  readonly name = 'aws_kms' as const;
  private readonly endpoint: string;
  constructor(private readonly s: AwsKmsSettings) {
    this.endpoint = (s.endpoint || `https://kms.${s.region}.amazonaws.com`).replace(/\/+$/, '') + '/';
    assertEndpoint(this.endpoint, 'KMS endpoint');
  }
  get keyRef(): string { return this.s.keyId; }

  private async call(target: 'Encrypt' | 'Decrypt' | 'ReEncrypt', payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = JSON.stringify(payload);
    const signed = signV4({
      method: 'POST', url: this.endpoint, body, region: this.s.region, service: 'kms',
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `TrentService.${target}` },
      credentials: { accessKeyId: this.s.accessKeyId, secretAccessKey: this.s.secretAccessKey, sessionToken: this.s.sessionToken },
    });
    const { host: _host, ...headers } = signed;
    const r = await httpRequest(this.endpoint, { method: 'POST', headers, body }).catch((e: Error) => { throw new KeyProviderError(`KMS ${target}: ${e.message}`, false); });
    if (r.status >= 200 && r.status < 300 && r.json && typeof r.json === 'object') return r.json as Record<string, unknown>;
    const j = (r.json ?? {}) as Record<string, unknown>;
    const type = String(j.__type ?? '').split('#').pop() ?? '';
    const msg = String(j.message ?? j.Message ?? '');
    const revoked = KMS_REVOKED.has(type) || r.status === 403;
    throw new KeyProviderError(`KMS ${target} refused: HTTP ${r.status}${type ? ` ${type}` : ''}${msg ? `: ${msg.slice(0, 200)}` : ''}`, revoked);
  }

  async wrap(plain: Buffer, context: string): Promise<string> {
    const r = await this.call('Encrypt', { KeyId: this.s.keyId, Plaintext: plain.toString('base64'), EncryptionContext: { workspace: context } });
    if (typeof r.CiphertextBlob !== 'string') throw new KeyProviderError('KMS Encrypt: no CiphertextBlob', false);
    return r.CiphertextBlob;
  }
  async unwrap(wrapped: string, context: string): Promise<Buffer> {
    const r = await this.call('Decrypt', { KeyId: this.s.keyId, CiphertextBlob: wrapped, EncryptionContext: { workspace: context } });
    if (typeof r.Plaintext !== 'string') throw new KeyProviderError('KMS Decrypt: no Plaintext', false);
    return Buffer.from(r.Plaintext, 'base64');
  }
  async rewrap(wrapped: string, context: string): Promise<string> {
    const r = await this.call('ReEncrypt', {
      CiphertextBlob: wrapped, SourceKeyId: this.s.keyId, SourceEncryptionContext: { workspace: context },
      DestinationKeyId: this.s.keyId, DestinationEncryptionContext: { workspace: context },
    });
    if (typeof r.CiphertextBlob !== 'string') throw new KeyProviderError('KMS ReEncrypt: no CiphertextBlob', false);
    return r.CiphertextBlob;
  }
  describe(): Record<string, string> {
    return { region: this.s.region, key: this.s.keyId, accessKeyId: this.s.accessKeyId.slice(0, 4) + '…' + this.s.accessKeyId.slice(-4), ...(this.s.endpoint ? { endpoint: this.s.endpoint } : {}) };
  }
}

export function keyProviderFor(s: ExternalKeySettings): KeyProvider {
  return s.provider === 'vault_transit' ? new VaultTransitProvider(s) : new AwsKmsProvider(s);
}
