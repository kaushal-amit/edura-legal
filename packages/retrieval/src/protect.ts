// Phase 8 — I: password-protected PDF and Office files. The password is used for one read and never stored.
import { cfb, decryptOffice } from './office-crypto.js';

export class PasswordError extends Error {
  readonly statusCode = 422;
  constructor(readonly code: 'password_required' | 'password_incorrect', readonly fileName: string, message?: string) {
    super(message ?? (code === 'password_required'
      ? `${fileName} is password-protected. Enter its password to upload it.`
      : `The password for ${fileName} is not correct.`));
    this.name = 'PasswordError';
  }
}

/** True when a pdf.js error means "needs a password" (PasswordException name or code 1 / 2). */
export function isPdfPasswordError(e: unknown): { incorrect: boolean } | null {
  const x = e as { name?: string; code?: number } | null;
  if (x?.name === 'PasswordException') return { incorrect: x.code === 2 };
  return null;
}

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
export const isOleFile = (b: Buffer): boolean => b.length > 8 && OLE_MAGIC.every((v, i) => b[i] === v);

/** True when an OOXML file (docx/xlsx/pptx) is an encrypted package (an OLE container holding EncryptedPackage). */
export function isEncryptedOffice(buf: Buffer): boolean {
  if (!isOleFile(buf)) return false;
  try {
    const c = cfb.read(buf, { type: 'buffer' });
    return !!cfb.find(c, 'EncryptedPackage') || !!cfb.find(c, '/EncryptionInfo');
  } catch { return false; }
}

/** Decrypts an encrypted OOXML package. Throws PasswordError for a missing or wrong password. */
export async function decryptOoxml(buf: Buffer, password: string | undefined, fileName: string): Promise<Buffer> {
  if (!password) throw new PasswordError('password_required', fileName);
  try {
    return await decryptOffice(buf, password);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).toLowerCase();
    if (/password|incorrect|wrong|verif|decrypt|hmac|key/.test(msg)) throw new PasswordError('password_incorrect', fileName);
    throw e;
  }
}

/** Cheap pre-check: does this PDF carry an /Encrypt entry? (Decides whether to try opening it without a password.) */
export function pdfHasEncryptEntry(buf: Buffer): boolean {
  return buf.includes('/Encrypt');
}

export type ProtectionState = 'none' | 'unlocked' | 'required' | 'incorrect';

/**
 * Upload-time check: does this file need a password, and is the supplied one right? Cheap for unprotected files.
 * Only PDF and the OOXML formats (docx, xlsx, pptx) can be protected. Nothing is stored.
 */
export async function checkProtection(buf: Buffer, ext: string, fileName: string, password?: string): Promise<ProtectionState> {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (e === 'pdf') {
    if (!pdfHasEncryptEntry(buf)) return 'none';
    const { getDocumentProxy } = await import('unpdf');
    const open = async (pw?: string) => {
      const pdf = await getDocumentProxy(new Uint8Array(buf), pw ? { password: pw } : {});
      await pdf.loadingTask?.destroy?.().catch?.(() => undefined);
    };
    try { await open(); return 'none'; } catch (err) {
      if (!isPdfPasswordError(err)) throw err;
    }
    if (!password) return 'required';
    try { await open(password); return 'unlocked'; } catch (err) {
      if (isPdfPasswordError(err)) return 'incorrect';
      throw err;
    }
  }
  if (e === 'docx' || e === 'xlsx' || e === 'pptx') {
    if (!isEncryptedOffice(buf)) return 'none';
    if (!password) return 'required';
    try { await decryptOoxml(buf, password, fileName); return 'unlocked'; } catch (err) {
      if (err instanceof PasswordError) return 'incorrect';
      throw err;
    }
  }
  return 'none';
}
