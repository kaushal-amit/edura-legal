// Thin typed wrappers over the CJS-only packages used for protected Office files.
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const cfb: any = require('cfb');

export async function decryptOffice(buf: Buffer, password: string): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod: any = require('officecrypto-tool');
  const api = mod.default ?? mod;
  const out = await api.decrypt(buf, { password });
  return Buffer.from(out);
}

export async function encryptOffice(buf: Buffer, password: string): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod: any = require('officecrypto-tool');
  const api = mod.default ?? mod;
  return Buffer.from(await api.encrypt(buf, { password }));
}
